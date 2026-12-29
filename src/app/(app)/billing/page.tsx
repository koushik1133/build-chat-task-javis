"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Ban, Banknote, BellOff, BellRing, CalendarClock, CheckCircle2, Clock, Copy, CopyPlus, FileCheck2, FileDown, FileMinus, Link2, ListChecks, Loader2, Mail, MessageSquare, Paperclip, Pencil, PiggyBank, Plus, Receipt, RefreshCw, RotateCcw, Send, Sparkles, Tag, Trash2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Pill, type Tone } from "@/components/ui/pill";
import { Checkbox, Input, Textarea } from "@/components/ui/input";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { isAbortError, useAbortable } from "@/components/ui/hooks";
import { PageContainer } from "@/components/page-container";
import { fmtDate, fmtMoney } from "@/lib/money/format";
import { BLANK_ITEM, LineItemsEditor, StatusPill, TotalsSummary, useDocTotals, useTaxRates, type LineItem } from "@/components/billing/shared";
import { BillablesDialog } from "@/components/billing/billables-dialog";
import { StatementsDialog } from "@/components/billing/statements-dialog";
import { RecurringTab } from "@/components/billing/recurring-tab";
import { PlanDialog } from "@/components/payment-plans/plan-dialog";
import { PlansTab } from "@/components/payment-plans/plans-tab";
import { PaymentRuleDialog } from "@/components/payment-plans/rule-dialog";
import { SettingsTab } from "@/components/billing/settings-tab";
import { PaymentsDialog, RecordPaymentDialog } from "@/components/billing/record-payment";
import { CustomerPicker, type PickedCustomer } from "@/components/billing/customer-picker";
import { CreateJobFromQuoteButton } from "@/components/jobs/create-job-from-quote-button";
import { CreditNoteDialog, CreditNoteList, RefundDialog, type CreditNote } from "@/components/billing/credit-notes";
import { InvoiceDiscountDialog } from "@/components/engagement/invoice-discount";
import { FilesDialog, type FilesTarget } from "@/components/attachments/files-dialog";
import { shownStatus } from "@/lib/money/credits";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";
import { PAGE_SIZE, appendPage, linkedRow, reloadLimit, withLinked } from "./list-paging";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { RowMenu } from "@/components/billing/row-menu";
import { useCanEdit } from "@/components/billing/use-can-edit";
import { checkCopiedLines, copyDoc, linkedProductIds, newDocRequest, priceChanges, withCurrentPrices, type CopyCatalogue, type CopyProduct, type CopyRate } from "@/lib/billing/copy-doc";

interface Quote {
  id: string; number: string; status: string; currency: string; total_minor: number; contact_id: string | null; contact_name: string | null;
  contact_email: string | null; items: LineItem[]; valid_until: string | null; terms_text: string | null; notes: string | null; created_at: string; sent_at: string | null;
  followup_count?: number; followups_stopped?: boolean;
}
interface Invoice {
  id: string; number: string; status: string; currency: string; total_minor: number; paid_minor: number; credited_minor: number; refunded_minor: number; outstanding_minor: number; refund_due_minor: number;
  contact_id: string | null; contact_name: string | null; contact_email: string | null; items: LineItem[]; lines_version: string; due_at: string | null; terms_days: number | null; notes: string | null; created_at: string; quote_id: string | null; reminder_count: number;
}
/** The document the New / Edit dialog works on: nothing = a new one. */
type EditTarget = { kind: "quote"; doc: Quote } | { kind: "invoice"; doc: Invoice };
interface ProviderInfo { id: string; configured: boolean; active: boolean }
type SyncState = "synced" | "pending" | "error";
const SYNC_TONE: Record<SyncState, Tone> = { synced: "success", pending: "info", error: "danger" };

type Tab = "quotes" | "invoices" | "plans" | "recurring" | "settings";
type InvoiceView = "invoices" | "credit_notes";
type Notice = { tone: "success" | "info" | "error"; text: string };

const spinner = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.detail?.formErrors?.[0] ?? (typeof data?.detail === "string" ? data.detail : null) ?? data?.error ?? `Request failed (${res.status})`);
  return data as T;
}

export default function BillingPage() {
  const [tab, setTab] = useState<Tab>("quotes");
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dialog, setDialog] = useState<null | "quote" | "invoice">(null);
  const [editing, setEditing] = useState<EditTarget | null>(null);
  // An existing document whose customer, lines and notes a new one starts from.
  const [copying, setCopying] = useState<EditTarget | null>(null);
  const [payFor, setPayFor] = useState<Invoice | null>(null);
  const [paymentsFor, setPaymentsFor] = useState<Invoice | null>(null);
  const [acceptFor, setAcceptFor] = useState<Quote | null>(null);
  const [creditFor, setCreditFor] = useState<Invoice | null>(null);
  const [discountFor, setDiscountFor] = useState<Invoice | null>(null);
  const [billablesFor, setBillablesFor] = useState<Invoice | null>(null);
  const [refundFor, setRefundFor] = useState<Invoice | null>(null);
  const [planFor, setPlanFor] = useState<Invoice | null>(null);
  const [termsFor, setTermsFor] = useState<Quote | null>(null);
  const [statements, setStatements] = useState(false);
  // Whether this workspace emails customers who have not answered a quote.
  const [followupsOn, setFollowupsOn] = useState(false);
  const [filesFor, setFilesFor] = useState<FilesTarget | null>(null);
  const [creditNotes, setCreditNotes] = useState<CreditNote[]>([]);
  const [invoiceView, setInvoiceView] = useState<InvoiceView>("invoices");
  const [busyId, setBusyId] = useState<string | null>(null);
  // Accounting sync pills: only when a ledger is connected (one fetch, then the invoice links).
  const [syncState, setSyncState] = useState<Record<string, SyncState> | null>(null);
  const nextSignal = useAbortable();
  const router = useRouter();
  const confirm = useConfirm();
  const canEdit = useCanEdit("billing");
  // Where each list's next page starts; null when everything is on screen.
  const [quoteCursor, setQuoteCursor] = useState<string | null>(null);
  const [invoiceCursor, setInvoiceCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const shownRef = useRef({ quotes: 0, invoices: 0 });
  shownRef.current = { quotes: quotes.length, invoices: invoices.length };
  // Bumped by every reload, so a "load more" answered afterwards is dropped.
  const generation = useRef(0);

  // Deep link from Home quick actions: /billing?new=quote|invoice opens the dialog once, then the URL is cleaned.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("tab") === "plans") setTab("plans");
    const want = new URLSearchParams(window.location.search).get("new");
    if (want !== "quote" && want !== "invoice") return;
    setTab(want === "quote" ? "quotes" : "invoices");
    setDialog(want);
    router.replace("/billing", { scroll: false });
  }, [router]);

  // Deep link: /billing?invoice=<id> or ?quote=<id> switches to that tab, scrolls to the row and highlights it.
  const [focus, setFocus] = useState<ReturnType<typeof linkedRow>>(null);
  const scrolledTo = useRef<string | null>(null);
  useEffect(() => {
    const linked = linkedRow(window.location.search);
    if (!linked) return;
    setTab(linked.kind === "quote" ? "quotes" : "invoices");
    setInvoiceView("invoices");
    setFocus(linked);
  }, []);
  useEffect(() => {
    if (!focus || loading) return;
    const id = `${focus.kind}-${focus.id}`;
    // Once only: "Load more" must not pull the page back to the linked row.
    if (scrolledTo.current === id) return;
    const el = document.getElementById(id);
    if (!el) return;
    scrolledTo.current = id;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focus, loading, quotes, invoices, tab]);

  const load = useCallback(async () => {
    const signal = nextSignal();
    generation.current++;
    setLoading(true);
    setError(null);
    try {
      const [q, i, cn] = await Promise.all([
        api<{ quotes: Quote[]; next_cursor: string | null; followups_enabled?: boolean }>(`/api/quotes?limit=${reloadLimit(shownRef.current.quotes)}`, { signal }),
        api<{ invoices: Invoice[]; next_cursor: string | null; providers: ProviderInfo[] }>(`/api/invoices?limit=${reloadLimit(shownRef.current.invoices)}`, { signal }),
        api<{ credit_notes: CreditNote[] }>("/api/credit-notes", { signal }).catch(() => ({ credit_notes: [] as CreditNote[] })),
      ]);
      const linked = linkedRow(window.location.search);
      const [quoteRows, invoiceRows] = await Promise.all([
        withLinked(q.quotes, linked?.kind === "quote" ? linked.id : null, async (id) => (await api<{ quote: Quote }>(`/api/quotes/${encodeURIComponent(id)}`, { signal })).quote),
        withLinked(i.invoices, linked?.kind === "invoice" ? linked.id : null, async (id) => (await api<{ invoice: Invoice }>(`/api/invoices/${encodeURIComponent(id)}`, { signal })).invoice),
      ]);
      // A newer reload has started meanwhile: its answer is the one to show.
      if (signal.aborted) return;
      setQuoteCursor(q.next_cursor ?? null);
      setInvoiceCursor(i.next_cursor ?? null);
      setQuotes(quoteRows);
      setFollowupsOn(q.followups_enabled === true);
      setInvoices(invoiceRows);
      setProviders(i.providers);
      setCreditNotes(cn.credit_notes);
      void (async () => {
        try {
          const c = await api<{ connections: Array<{ status: string }> }>("/api/accounting/connections", { signal });
          if (!c.connections.some((x) => x.status !== "disabled")) return setSyncState(null);
          const l = await api<{ links: Array<{ entity_id: string; state: SyncState }> }>("/api/accounting/links?kind=invoice", { signal });
          const map: Record<string, SyncState> = {};
          for (const link of l.links) if (!(link.entity_id in map) || link.state === "error") map[link.entity_id] = link.state;
          setSyncState(map);
        } catch {
          /* pills are decorative; never block billing */
        }
      })();
    } catch (e) {
      if (isAbortError(e)) return;
      setError(e instanceof Error ? e.message : "Could not load billing.");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [nextSignal]);
  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = useCallback(
    async (kind: "quotes" | "invoices") => {
      const cursor = kind === "quotes" ? quoteCursor : invoiceCursor;
      if (!cursor) return;
      const started = generation.current;
      setLoadingMore(true);
      try {
        const r = await api<{ quotes?: Quote[]; invoices?: Invoice[]; next_cursor: string | null }>(`/api/${kind}?limit=${PAGE_SIZE}&cursor=${encodeURIComponent(cursor)}`);
        if (started !== generation.current) return;
        if (kind === "quotes") {
          setQuotes((prev) => appendPage(prev, r.quotes ?? []));
          setQuoteCursor(r.next_cursor ?? null);
        } else {
          setInvoices((prev) => appendPage(prev, r.invoices ?? []));
          setInvoiceCursor(r.next_cursor ?? null);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : `Could not load more ${kind}.`);
      } finally {
        setLoadingMore(false);
      }
    },
    [quoteCursor, invoiceCursor]
  );

  const act = useCallback(
    async (id: string, fn: () => Promise<string | void>) => {
      setBusyId(id);
      setNotice(null);
      try {
        const msg = await fn();
        if (msg) setNotice({ tone: "success", text: msg });
        await load();
      } catch (e) {
        setNotice({ tone: "error", text: e instanceof Error ? e.message : "Action failed." });
      } finally {
        setBusyId(null);
      }
    },
    [load]
  );

  const copy = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice({ tone: "success", text: "Link copied to clipboard." });
    } catch {
      setNotice({ tone: "info", text });
    }
  }, []);

  const tabs = useMemo(
    () => [
      // While there is another page the total is not known, so it is not shown as if it were.
      { id: "quotes" as const, label: quoteCursor ? `Quotes (${quotes.length}+)` : "Quotes", count: quoteCursor ? undefined : quotes.length },
      { id: "invoices" as const, label: invoiceCursor ? `Invoices (${invoices.length}+)` : "Invoices", count: invoiceCursor ? undefined : invoices.length },
      { id: "plans" as const, label: "Plans" },
      { id: "recurring" as const, label: "Recurring" },
      { id: "settings" as const, label: "Settings" },
    ],
    [quotes.length, invoices.length, quoteCursor, invoiceCursor]
  );
  const active = providers.find((p) => p.active);
  const empty = quotes.length === 0 && invoices.length === 0;

  return (
    <PageContainer
      wide
      title="Billing"
      description="Quotes your clients can accept online, invoices they can pay, and the money that came in."
      tooltip="Send a quote, get it accepted with email verification, convert it to an invoice and collect payment through a share link."
      className="pb-24"
      actions={
        <>
          <Button variant="outline" size="icon" touch onClick={() => void load()} disabled={loading} aria-label="Refresh billing">
            {loading ? spinner : <RefreshCw className="h-4 w-4" aria-hidden />}
          </Button>
          {canEdit && (tab === "quotes" || tab === "invoices") && (
            <Button touch onClick={() => setDialog(tab === "quotes" ? "quote" : "invoice")}>
              <Plus className="h-4 w-4" aria-hidden /> New {tab === "quotes" ? "quote" : "invoice"}
            </Button>
          )}
        </>
      }
    >
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Tabs id="billing" label="Billing section" tabs={tabs} value={tab} onChange={setTab} className="w-full sm:w-fit" />
        {active && (
          <p className="text-xs text-muted-foreground">
            Online payments: <Link href="/settings/payments" className="font-medium underline underline-offset-4">{!active.configured ? "not set up" : active.id === "simulated" ? "test mode, no money moves" : active.id.charAt(0).toUpperCase() + active.id.slice(1)}</Link>
          </p>
        )}
      </div>

      {error && !empty && (
        <Banner tone="error" onDismiss={() => setError(null)}>
          {error}
        </Banner>
      )}
      {notice && (
        <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Banner>
      )}

      <TabPanel id="billing" value={tab}>
        <div aria-busy={loading || undefined}>
          {loading && empty ? (
            <Loading label="Loading billing…" className="rounded-xl border border-border bg-card" />
          ) : error && empty ? (
            <ErrorState message={error} onRetry={() => void load()} />
          ) : tab === "quotes" ? (
            <QuoteList
              canEdit={canEdit}
              focusId={focus?.kind === "quote" ? focus.id : null}
              quotes={quotes}
              busyId={busyId}
              onFiles={(q) => setFilesFor({ kind: "quote", id: q.id, label: q.number })}
              onTerms={(q) => setTermsFor(q)}
              onEdit={(q) => setEditing({ kind: "quote", doc: q })}
              onDuplicate={(q) => setCopying({ kind: "quote", doc: q })}
              onAccept={(q) => setAcceptFor(q)}
              followupsOn={followupsOn}
              onFollowups={(q) =>
                act(q.id, async () => {
                  const stopped = !q.followups_stopped;
                  await api(`/api/quotes/${q.id}/followups`, { method: "POST", body: JSON.stringify({ stopped }) });
                  return stopped ? `Follow-ups stopped for ${q.number}.` : `Follow-ups are on again for ${q.number}.`;
                })
              }
              onNew={() => setDialog("quote")}
              onSend={(q) =>
                act(q.id, async () => {
                  const r = await api<{ url: string }>(`/api/quotes/${q.id}/send`, { method: "POST", body: "{}" });
                  return `Quote ${q.number} sent. Link: ${r.url}`;
                })
              }
              onConvert={(q) =>
                act(q.id, async () => {
                  const r = await api<{ invoice: Invoice }>(`/api/quotes/${q.id}/convert`, { method: "POST" });
                  setTab("invoices");
                  return `Created invoice ${r.invoice.number}.`;
                })
              }
              onDelete={async (q) => {
                if (!(await confirm({ title: `Delete draft ${q.number}?`, body: "The draft is removed for good. It was never sent.", confirmLabel: "Delete draft", tone: "danger" }))) return;
                void act(q.id, async () => {
                  await api(`/api/quotes/${q.id}`, { method: "DELETE" });
                  return `Deleted ${q.number}.`;
                });
              }}
              onSuggest={(q) =>
                act(q.id, async () => {
                  const r = await api<{ suggestion: { items: Array<{ description: string; basis: string; suggested_min_minor: number | null; suggested_max_minor: number | null; expectedWinProbability: number }> } }>(`/api/quotes/${q.id}/pricing-suggestion`);
                  const lines = r.suggestion.items.map((i) =>
                    i.basis === "history" && i.suggested_min_minor !== null && i.suggested_max_minor !== null
                      ? `${i.description}: ${fmtMoney(i.suggested_min_minor, q.currency)}–${fmtMoney(i.suggested_max_minor, q.currency)} (win now ${Math.round(i.expectedWinProbability * 100)}%)`
                      : `${i.description}: not enough history`
                  );
                  return `Pricing for ${q.number} — ${lines.join(" · ")}. Full detail on Insights → Pricing.`;
                })
              }
              onDecline={async (q) => {
                if (!(await confirm({ title: `Decline quote ${q.number}?`, body: "The customer can no longer accept it, and any stock held for it is released.", confirmLabel: "Decline quote", tone: "danger" }))) return;
                void act(q.id, async () => {
                  await api(`/api/quotes/${q.id}/decline`, { method: "POST", body: "{}" });
                  return `Declined ${q.number}.`;
                });
              }}
            />
          ) : tab === "plans" ? (
            <PlansTab onNotice={setNotice} onChanged={() => void load()} />
          ) : tab === "recurring" ? (
            <RecurringTab onNotice={setNotice} onInvoiceCreated={() => void load()} />
          ) : tab === "settings" ? (
            <SettingsTab onNotice={(n) => { setNotice(n); if (n.tone === "success" && !empty) void load(); }} />
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-2 text-xs" role="group" aria-label="Invoice view">
                <Button size="sm" variant={invoiceView === "invoices" ? "default" : "outline"} touch onClick={() => setInvoiceView("invoices")} aria-pressed={invoiceView === "invoices"}>Invoices</Button>
                <Button size="sm" variant={invoiceView === "credit_notes" ? "default" : "outline"} touch onClick={() => setInvoiceView("credit_notes")} aria-pressed={invoiceView === "credit_notes"}>
                  Credit notes{creditNotes.length > 0 ? ` (${creditNotes.length})` : ""}
                </Button>
                {canEdit && invoiceView === "invoices" && invoices.length > 0 && (
                  <Button size="sm" variant="outline" touch className="ms-auto" onClick={() => setStatements(true)}>
                    <Mail className="h-3.5 w-3.5" aria-hidden /> Send statements
                  </Button>
                )}
              </div>
              {invoiceView === "credit_notes" ? (
                <CreditNoteList
                  canEdit={canEdit}
                  notes={creditNotes}
                  busyId={busyId}
                  onIssue={(n) => act(n.id, async () => {
                    await api(`/api/credit-notes/${n.id}/issue`, { method: "POST" });
                    return `Issued ${n.number}.`;
                  })}
                  onDelete={async (n) => {
                    if (!(await confirm({ title: `Delete draft ${n.number}?`, body: "The draft credit note is removed for good.", confirmLabel: "Delete draft", tone: "danger" }))) return;
                    void act(n.id, async () => {
                      await api(`/api/credit-notes/${n.id}`, { method: "DELETE" });
                      return `Deleted ${n.number}.`;
                    });
                  }}
                />
              ) : (
            <InvoiceList
              canEdit={canEdit}
              focusId={focus?.kind === "invoice" ? focus.id : null}
              invoices={invoices}
              syncState={syncState}
              busyId={busyId}
              onFiles={(i) => setFilesFor({ kind: "invoice", id: i.id, label: i.number })}
              onNew={() => setDialog("invoice")}
              onCopy={copy}
              onCreditNote={(i) => setCreditFor(i)}
              onDiscount={(i) => setDiscountFor(i)}
              onRefund={(i) => setRefundFor(i)}
              onBillables={(i) => setBillablesFor(i)}
              onRecordPayment={(i) => setPayFor(i)}
              onPayments={(i) => setPaymentsFor(i)}
              onEdit={(i) => setEditing({ kind: "invoice", doc: i })}
              onDuplicate={(i) => setCopying({ kind: "invoice", doc: i })}
              onSend={(i) =>
                act(i.id, async () => {
                  const r = await api<{ url: string }>(`/api/invoices/${i.id}/send`, { method: "POST", body: "{}" });
                  return `Invoice ${i.number} sent. Link: ${r.url}`;
                })
              }
              onPayLink={(i) =>
                act(i.id, async () => {
                  const r = await api<{ url: string }>(`/api/invoices/${i.id}/pay-link`, { method: "POST" });
                  await copy(r.url);
                  return `Pay link for ${i.number}: ${r.url}`;
                })
              }
              onPlan={(i) => setPlanFor(i)}
              onTextPay={(i) =>
                act(i.id, async () => {
                  const r = await api<{ phone: string }>(`/api/invoices/${i.id}/text-pay`, { method: "POST" });
                  return `Payment link for ${i.number} texted to ${r.phone}.`;
                })
              }
              onVoid={async (i) => {
                if (!(await confirm({ title: `Void invoice ${i.number}?`, body: "The customer can no longer pay it. This cannot be undone.", confirmLabel: "Void invoice", tone: "danger" }))) return;
                void act(i.id, async () => {
                  await api(`/api/invoices/${i.id}/void`, { method: "POST" });
                  return `Voided ${i.number}.`;
                });
              }}
            />
              )}
            </>
          )}
          {((tab === "quotes" && quoteCursor) || (tab === "invoices" && invoiceView === "invoices" && invoiceCursor)) && (
            <div className="mt-3 flex justify-center">
              <Button variant="outline" touch disabled={loadingMore || loading} onClick={() => void loadMore(tab === "quotes" ? "quotes" : "invoices")}>
                {loadingMore && spinner} Load more {tab === "quotes" ? "quotes" : "invoices"}
              </Button>
            </div>
          )}
        </div>
      </TabPanel>

      {planFor && (
        <PlanDialog
          invoice={planFor}
          onClose={() => setPlanFor(null)}
          onDone={(msg) => {
            setPlanFor(null);
            setNotice({ tone: "success", text: msg });
            setTab("plans");
            void load();
          }}
        />
      )}
      {termsFor && (
        <PaymentRuleDialog
          kind="quote"
          targetId={termsFor.id}
          title={termsFor.number}
          currency={termsFor.currency}
          onClose={() => setTermsFor(null)}
          onSaved={(msg) => {
            setTermsFor(null);
            setNotice({ tone: "success", text: msg });
          }}
        />
      )}
      {statements && (
        <StatementsDialog
          onClose={() => setStatements(false)}
          onDone={(n) => {
            setStatements(false);
            setNotice(n);
          }}
        />
      )}
      {filesFor && <FilesDialog target={filesFor} canEdit={canEdit} onClose={() => setFilesFor(null)} />}

      {creditFor && (
        <CreditNoteDialog
          invoice={creditFor}
          onClose={() => setCreditFor(null)}
          onCreated={(msg) => {
            setCreditFor(null);
            setNotice({ tone: "success", text: msg });
            setInvoiceView("credit_notes");
            void load();
          }}
        />
      )}
      {discountFor && (
        <InvoiceDiscountDialog
          invoice={discountFor}
          onClose={() => setDiscountFor(null)}
          onDone={(msg) => {
            setDiscountFor(null);
            setNotice({ tone: "success", text: msg });
            void load();
          }}
        />
      )}
      {billablesFor && (
        <BillablesDialog
          invoice={billablesFor}
          onClose={() => setBillablesFor(null)}
          onDone={(msg) => {
            setBillablesFor(null);
            setNotice({ tone: "success", text: msg });
            void load();
          }}
        />
      )}
      {refundFor && (
        <RefundDialog
          invoice={refundFor}
          onClose={() => setRefundFor(null)}
          onDone={(msg) => {
            setRefundFor(null);
            setNotice({ tone: "success", text: msg });
            void load();
          }}
        />
      )}

      {payFor && (
        <RecordPaymentDialog
          invoice={payFor}
          onClose={() => setPayFor(null)}
          onDone={(msg) => {
            setPayFor(null);
            setNotice({ tone: "success", text: msg });
            void load();
          }}
        />
      )}
      {paymentsFor && <PaymentsDialog invoice={paymentsFor} onClose={() => setPaymentsFor(null)} onNotice={(n) => { setNotice(n); void load(); }} />}
      {acceptFor && (
        <AcceptQuoteDialog
          quote={acceptFor}
          onClose={() => setAcceptFor(null)}
          onDone={(msg) => {
            setAcceptFor(null);
            setNotice({ tone: "success", text: msg });
            void load();
          }}
        />
      )}

      {(dialog || editing || copying) && (
        <DocDialog
          kind={editing?.kind ?? copying?.kind ?? (dialog as "quote" | "invoice")}
          existing={editing}
          copyFrom={copying}
          onEditFailed={() => void load()}
          onClose={() => {
            setDialog(null);
            setEditing(null);
            setCopying(null);
          }}
          onSaved={(msg, addWork) => {
            setDialog(null);
            setEditing(null);
            setCopying(null);
            if (addWork) {
              setTab("invoices");
              setInvoiceView("invoices");
              setBillablesFor(addWork);
            }
            setNotice({ tone: "success", text: msg });
            void load();
          }}
        />
      )}
    </PageContainer>
  );
}

/* ───────────────────────── lists ───────────────────────── */

function QuoteList({ canEdit, focusId, quotes, busyId, onNew, onSend, onConvert, onDelete, onDecline, onSuggest, onFiles, onTerms, onEdit, onDuplicate, onAccept, onFollowups, followupsOn }: {
  canEdit: boolean;
  onTerms: (q: Quote) => void; onEdit: (q: Quote) => void; onDuplicate: (q: Quote) => void; onAccept: (q: Quote) => void; onFollowups: (q: Quote) => void; followupsOn: boolean;
  focusId?: string | null; quotes: Quote[]; busyId: string | null; onNew: () => void; onFiles: (q: Quote) => void;
  onSend: (q: Quote) => void; onConvert: (q: Quote) => void; onDelete: (q: Quote) => void; onDecline: (q: Quote) => void; onSuggest: (q: Quote) => void;
}) {
  if (quotes.length === 0) {
    return (
      <Empty
        icon={<Receipt className="h-5 w-5" />}
        title="No quotes yet"
        text="Create a quote, send the share link and your client can accept and sign it online."
        action={
          canEdit ? (
            <Button touch onClick={onNew}>
              <Plus className="h-4 w-4" aria-hidden /> New quote
            </Button>
          ) : undefined
        }
      />
    );
  }
  return (
    <ul className="divide-y divide-border rounded-xl border border-border bg-card" aria-label="Quotes">
      {quotes.map((q) => (
        <QuoteRow key={q.id} canEdit={canEdit} focused={focusId === q.id} onTerms={onTerms} onEdit={onEdit} onDuplicate={onDuplicate} onAccept={onAccept} onFollowups={onFollowups} followupsOn={followupsOn} q={q} busy={busyId === q.id} onFiles={onFiles} onSend={onSend} onConvert={onConvert} onDelete={onDelete} onDecline={onDecline} onSuggest={onSuggest} />
      ))}
    </ul>
  );
}

/** A list row: what it is, the amount in its own column, then the next step and "More". */
const ROW = "flex scroll-mt-24 flex-col gap-3 px-4 py-3 lg:flex-row lg:items-center";
const ACTIONS = "flex flex-wrap items-center gap-1.5 sm:gap-2 lg:w-[22rem] lg:shrink-0 lg:justify-end";

const QuoteRow = memo(function QuoteRow({ q, canEdit, focused, busy, onSend, onConvert, onDelete, onDecline, onSuggest, onFiles, onTerms, onEdit, onDuplicate, onAccept, onFollowups, followupsOn }: {
  q: Quote; canEdit: boolean; focused?: boolean; busy: boolean; onTerms: (q: Quote) => void; onFiles: (q: Quote) => void; onEdit: (q: Quote) => void; onDuplicate: (q: Quote) => void; onAccept: (q: Quote) => void; onFollowups: (q: Quote) => void; followupsOn: boolean;
  onSend: (q: Quote) => void; onConvert: (q: Quote) => void; onDelete: (q: Quote) => void; onDecline: (q: Quote) => void; onSuggest: (q: Quote) => void;
}) {
  // A quote that ran out can go out again once it has a new end date (or none).
  const reopened = q.status === "expired" && (!q.valid_until || new Date(q.valid_until).getTime() > Date.now());
  const canSend = canEdit && (["draft", "sent", "viewed"].includes(q.status) || reopened);
  // Open means not yet agreed or turned down: it can still be changed, and a phone agreement can be recorded.
  const editable = canEdit && !["accepted", "declined"].includes(q.status);
  const waiting = ["sent", "viewed"].includes(q.status);
  const canAccept = canSend && !reopened && q.items.length > 0;
  // The row shows the next step for its status; everything else is under More.
  const showAccept = waiting && canAccept;
  const showEdit = editable && !waiting;
  return (
    <li id={`quote-${q.id}`} className={`${ROW}${focused ? " bg-primary/5 ring-2 ring-inset ring-primary/40" : ""}`} aria-busy={busy || undefined}>
      <div className="flex min-w-0 flex-1 items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm">{q.number}</span>
            <StatusPill status={q.status} />
          </div>
          <p className="mt-0.5 text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {q.contact_name ?? "No contact"} · {q.items.length} item{q.items.length === 1 ? "" : "s"} · {fmtDate(q.created_at)}
            {q.valid_until && ["draft", "sent", "viewed"].includes(q.status) ? ` · valid until ${fmtDate(q.valid_until)}` : ""}
            {(q.followup_count ?? 0) > 0 && ` · followed up ${q.followup_count === 1 ? "once" : `${q.followup_count} times`}`}
            {waiting && q.followups_stopped && " · follow-ups stopped"}
            {q.contact_email ? ` · ${q.contact_email}` : ""}
          </p>
        </div>
        <span className="shrink-0 font-medium tabular-nums lg:hidden">{fmtMoney(q.total_minor, q.currency)}</span>
      </div>
      <span className="hidden w-32 shrink-0 text-end font-medium tabular-nums lg:block">{fmtMoney(q.total_minor, q.currency)}</span>
      <div className={ACTIONS}>
        {showAccept && (
          <Button size="sm" variant="outline" touch disabled={busy} onClick={() => onAccept(q)} title="The customer agreed by phone or in person" aria-label={`Mark quote ${q.number} accepted`}>
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> Mark accepted
          </Button>
        )}
        {canSend && (
          <Button size="sm" variant="outline" touch disabled={busy} onClick={() => onSend(q)} title="Email a share link">
            <Send className="h-3.5 w-3.5" aria-hidden /> {waiting || reopened ? "Send again" : "Send"}
          </Button>
        )}
        {showEdit && (
          <Button size="sm" variant="outline" touch disabled={busy} onClick={() => onEdit(q)} title="Change the customer, lines, price or dates" aria-label={`Edit quote ${q.number}`}>
            <Pencil className="h-3.5 w-3.5" aria-hidden /> Edit
          </Button>
        )}
        {canEdit && q.status === "accepted" && (
          <Button size="sm" variant="outline" touch disabled={busy} onClick={() => onConvert(q)} title="Create an invoice from this quote">
            <FileCheck2 className="h-3.5 w-3.5" aria-hidden /> Create invoice
          </Button>
        )}
        {canEdit && (
          <>
            {q.status === "accepted" && <CreateJobFromQuoteButton quoteId={q.id} quoteNumber={q.number} />}
          </>
        )}
        <RowMenu
          label={`More actions for quote ${q.number}`}
          actions={[
            editable && !showEdit && { label: "Edit", icon: <Pencil aria-hidden />, disabled: busy, onSelect: () => onEdit(q) },
            canAccept && !showAccept && { label: "Mark accepted", icon: <CheckCircle2 aria-hidden />, disabled: busy, onSelect: () => onAccept(q) },
            canSend && q.items.length > 0 && { label: "Suggest pricing", icon: <Sparkles aria-hidden />, disabled: busy, onSelect: () => onSuggest(q) },
            canSend && { label: "Ask for a deposit", icon: <PiggyBank aria-hidden />, disabled: busy, onSelect: () => onTerms(q) },
            canEdit && waiting && (followupsOn || q.followups_stopped) && { label: q.followups_stopped ? "Resume follow-ups" : "Stop follow-ups", icon: q.followups_stopped ? <BellRing aria-hidden /> : <BellOff aria-hidden />, disabled: busy, onSelect: () => onFollowups(q) },
            canEdit && !["draft", "accepted"].includes(q.status) && { label: "Create invoice", icon: <FileCheck2 aria-hidden />, disabled: busy, onSelect: () => onConvert(q) },
            canEdit && { label: "Copy to new quote", icon: <CopyPlus aria-hidden />, disabled: busy, onSelect: () => onDuplicate(q) },
            { label: "Files", icon: <Paperclip aria-hidden />, onSelect: () => onFiles(q) },
            { label: q.status === "accepted" ? "Download signed PDF" : "Download PDF", icon: <FileDown aria-hidden />, href: `/api/quotes/${q.id}/pdf` },
            canEdit && waiting && { label: "Decline quote", icon: <XCircle aria-hidden />, danger: true, disabled: busy, onSelect: () => onDecline(q) },
            canEdit && q.status === "draft" && { label: "Delete draft", icon: <Trash2 aria-hidden />, danger: true, disabled: busy, onSelect: () => onDelete(q) },
          ]}
        />
        {busy && (
          <span role="status" className="inline-flex items-center">
            {spinner}
            <span className="sr-only">Working…</span>
          </span>
        )}
      </div>
    </li>
  );
});

function InvoiceList({ canEdit, focusId, invoices, syncState, busyId, onNew, onSend, onPayLink, onVoid, onCopy, onCreditNote, onRefund, onFiles, onDiscount, onPlan, onTextPay, onRecordPayment, onPayments, onEdit, onDuplicate, onBillables }: {
  canEdit: boolean;
  onPlan: (i: Invoice) => void; onTextPay: (i: Invoice) => void; onRecordPayment: (i: Invoice) => void; onPayments: (i: Invoice) => void; onEdit: (i: Invoice) => void; onDuplicate: (i: Invoice) => void; onBillables: (i: Invoice) => void;
  focusId?: string | null; invoices: Invoice[]; syncState: Record<string, SyncState> | null; busyId: string | null; onNew: () => void; onFiles: (i: Invoice) => void;
  onSend: (i: Invoice) => void; onPayLink: (i: Invoice) => void; onVoid: (i: Invoice) => void; onCopy: (t: string) => void;
  onCreditNote: (i: Invoice) => void; onRefund: (i: Invoice) => void; onDiscount: (i: Invoice) => void;
}) {
  if (invoices.length === 0) {
    return (
      <Empty
        icon={<Receipt className="h-5 w-5" />}
        title="No invoices yet"
        text="Convert an accepted quote into an invoice, or create one directly and share a pay link."
        action={
          canEdit ? (
            <Button touch onClick={onNew}>
              <Plus className="h-4 w-4" aria-hidden /> New invoice
            </Button>
          ) : undefined
        }
      />
    );
  }
  return (
    <ul className="divide-y divide-border rounded-xl border border-border bg-card" aria-label="Invoices">
      {invoices.map((i) => (
        <InvoiceRow key={i.id} canEdit={canEdit} onPlan={onPlan} onTextPay={onTextPay} onRecordPayment={onRecordPayment} onPayments={onPayments} onEdit={onEdit} onDuplicate={onDuplicate} onBillables={onBillables} i={i} focused={focusId === i.id} sync={syncState ? (syncState[i.id] ?? (i.status === "draft" || i.status === "void" ? null : "pending")) : null} busy={busyId === i.id} onFiles={onFiles} onSend={onSend} onPayLink={onPayLink} onVoid={onVoid} onCopy={onCopy} onCreditNote={onCreditNote} onRefund={onRefund} onDiscount={onDiscount} />
      ))}
    </ul>
  );
}

const InvoiceRow = memo(function InvoiceRow({ i, canEdit, focused, sync, busy, onSend, onPayLink, onVoid, onCopy, onCreditNote, onRefund, onFiles, onDiscount, onPlan, onTextPay, onRecordPayment, onPayments, onEdit, onDuplicate, onBillables }: {
  canEdit: boolean;
  onPlan: (i: Invoice) => void; onTextPay: (i: Invoice) => void; onRecordPayment: (i: Invoice) => void; onPayments: (i: Invoice) => void; onEdit: (i: Invoice) => void; onDuplicate: (i: Invoice) => void; onBillables: (i: Invoice) => void;
  i: Invoice; focused?: boolean; sync: SyncState | null; busy: boolean; onFiles: (i: Invoice) => void;
  onSend: (i: Invoice) => void; onPayLink: (i: Invoice) => void; onVoid: (i: Invoice) => void; onCopy: (t: string) => void;
  onCreditNote: (i: Invoice) => void; onRefund: (i: Invoice) => void; onDiscount: (i: Invoice) => void;
}) {
  const open = canEdit && !["paid", "void"].includes(i.status);
  const issued = canEdit && !["draft", "void"].includes(i.status);
  const hasPayments = i.paid_minor > 0 || i.refunded_minor > 0;
  // The row shows the next step: take or ask for the money. A draft is checked and sent; a settled one shows its payments.
  const showRecord = open && i.status !== "draft" && i.outstanding_minor > 0;
  const showEdit = open && i.status === "draft";
  const showPayments = hasPayments && !open;
  return (
    <li id={`invoice-${i.id}`} className={`${ROW}${focused ? " bg-primary/5 ring-2 ring-inset ring-primary/40" : ""}`} aria-busy={busy || undefined}>
      <div className="flex min-w-0 flex-1 items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm">{i.number}</span>
            <StatusPill status={shownStatus(i)} />
            {sync && <Pill tone={SYNC_TONE[sync]} title="Accounting sync">{sync === "synced" ? "Synced" : sync === "error" ? "Sync error" : "Sync pending"}</Pill>}
          </div>
          <p className="mt-0.5 text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {i.contact_name ?? "No contact"} · due {fmtDate(i.due_at)}
            {i.paid_minor > 0 && ` · paid ${fmtMoney(i.paid_minor, i.currency)}`}
            {i.credited_minor > 0 && ` · credited ${fmtMoney(i.credited_minor, i.currency)}`}
            {i.credited_minor > 0 && i.outstanding_minor > 0 && ` · owed ${fmtMoney(i.outstanding_minor, i.currency)}`}
            {i.refund_due_minor > 0 && ` · ${fmtMoney(i.refund_due_minor, i.currency)} to give back`}
            {i.refunded_minor > 0 && ` · refunded ${fmtMoney(i.refunded_minor, i.currency)}`}
            {i.status === "overdue" && i.reminder_count > 0 && ` · ${i.reminder_count} reminder${i.reminder_count === 1 ? "" : "s"} sent`}
            {i.contact_email ? ` · ${i.contact_email}` : ""}
          </p>
        </div>
        <span className="shrink-0 font-medium tabular-nums lg:hidden">{fmtMoney(i.total_minor, i.currency)}</span>
      </div>
      <span className="hidden w-32 shrink-0 text-end font-medium tabular-nums lg:block">{fmtMoney(i.total_minor, i.currency)}</span>
      <div className={ACTIONS}>
        {showRecord && (
          <Button size="sm" variant="outline" touch disabled={busy} onClick={() => onRecordPayment(i)} title="Cash, bank transfer, cheque, card machine or UPI received" aria-label={`Record a payment on invoice ${i.number}`}>
            <Banknote className="h-3.5 w-3.5" aria-hidden /> Record payment
          </Button>
        )}
        {open && (
          <Button size="sm" variant="outline" touch disabled={busy} onClick={() => onSend(i)}>
            <Send className="h-3.5 w-3.5" aria-hidden /> Send
          </Button>
        )}
        {showEdit && (
          <Button size="sm" variant="outline" touch disabled={busy} onClick={() => onEdit(i)} title="Change the customer, lines, price or due date" aria-label={`Edit invoice ${i.number}`}>
            <Pencil className="h-3.5 w-3.5" aria-hidden /> Edit
          </Button>
        )}
        {showPayments && (
          <Button size="sm" variant="outline" touch disabled={busy} onClick={() => onPayments(i)} title="See each payment and email its receipt again" aria-label={`Payments on invoice ${i.number}`}>
            <ListChecks className="h-3.5 w-3.5" aria-hidden /> Payments
          </Button>
        )}
        <RowMenu
          label={`More actions for invoice ${i.number}`}
          actions={[
            open && !showRecord && i.outstanding_minor > 0 && { label: "Record payment", icon: <Banknote aria-hidden />, disabled: busy, onSelect: () => onRecordPayment(i) },
            open && !showEdit && { label: "Edit", icon: <Pencil aria-hidden />, disabled: busy, onSelect: () => onEdit(i) },
            showEdit && { label: "Add unbilled time and expenses", icon: <Clock aria-hidden />, disabled: busy, onSelect: () => onBillables(i) },
            open && { label: "Copy payment link", icon: <Link2 aria-hidden />, disabled: busy, onSelect: () => onPayLink(i) },
            open && { label: "Text payment link", icon: <MessageSquare aria-hidden />, disabled: busy, onSelect: () => onTextPay(i) },
            open && { label: "Pay in instalments", icon: <CalendarClock aria-hidden />, disabled: busy, onSelect: () => onPlan(i) },
            open && { label: "Apply a discount", icon: <Tag aria-hidden />, disabled: busy, onSelect: () => onDiscount(i) },
            hasPayments && !showPayments && { label: "Payments and receipts", icon: <ListChecks aria-hidden />, disabled: busy, onSelect: () => onPayments(i) },
            issued && { label: "Credit note", icon: <FileMinus aria-hidden />, disabled: busy, onSelect: () => onCreditNote(i) },
            canEdit && i.paid_minor > 0 && { label: "Refund", icon: <RotateCcw aria-hidden />, disabled: busy, onSelect: () => onRefund(i) },
            canEdit && { label: "Copy to new invoice", icon: <CopyPlus aria-hidden />, disabled: busy, onSelect: () => onDuplicate(i) },
            { label: "Files", icon: <Paperclip aria-hidden />, onSelect: () => onFiles(i) },
            { label: "Download PDF", icon: <FileDown aria-hidden />, href: `/api/invoices/${i.id}/pdf` },
            { label: "Copy invoice number", icon: <Copy aria-hidden />, onSelect: () => onCopy(i.number) },
            open && { label: "Void invoice", icon: <Ban aria-hidden />, danger: true, disabled: busy, onSelect: () => onVoid(i) },
          ]}
        />
        {busy && (
          <span role="status" className="inline-flex items-center">
            {spinner}
            <span className="sr-only">Working…</span>
          </span>
        )}
      </div>
    </li>
  );
});

/* ───────────────────────── new / edit quote or invoice ───────────────────────── */

/** An ISO moment as the YYYY-MM-DD of the person's own calendar (what a date input shows). */
function toDateInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Today's tax rates and the copied products, read one by one: the product list is paged, so a missing one proves nothing there. */
async function readCatalogue(productIds: string[], signal: AbortSignal): Promise<CopyCatalogue> {
  const products = new Map<string, CopyProduct | null>();
  const one = async (id: string) => {
    try {
      const res = await fetch(`/api/products/${encodeURIComponent(id)}`, { signal });
      if (res.status === 404) products.set(id, null);
      else if (res.ok) products.set(id, ((await res.json()) as { product: CopyProduct }).product);
    } catch {
      /* left out of the map: the dialog says it could not be checked */
    }
  };
  const rates = api<{ rates: CopyRate[] }>("/api/tax-rates?all=1", { signal }).then((r) => r.rates, () => null);
  for (let n = 0; n < productIds.length && !signal.aborted; n += 6) await Promise.all(productIds.slice(n, n + 6).map(one));
  return { rates: await rates, products };
}

function DocDialog({ kind, existing, copyFrom, onClose, onSaved, onEditFailed }: {
  kind: "quote" | "invoice"; existing: EditTarget | null;
  /** Start a new document from this one. It is only read, never changed. */
  copyFrom?: EditTarget | null;
  onClose: () => void;
  /** `addWork` is the new draft when the person wants to put unbilled time and expenses on it next. */
  onSaved: (msg: string, addWork?: Invoice) => void;
  /** The save was refused, perhaps because the document changed: the list behind is read again, and what was typed stays. */
  onEditFailed?: () => void;
}) {
  const workspaceCurrency = useWorkspaceCurrency();
  const doc = existing?.doc ?? null;
  const invoiceDoc = existing?.kind === "invoice" ? existing.doc : null;
  // What was paid, refunded or credited fixes parts of an invoice: the currency, and (once credited) the lines.
  const currencyLocked = Boolean(invoiceDoc && (invoiceDoc.paid_minor > 0 || invoiceDoc.refunded_minor > 0 || invoiceDoc.credited_minor > 0));
  const linesLocked = Boolean(invoiceDoc && invoiceDoc.credited_minor > 0);
  const paid = invoiceDoc?.paid_minor ?? 0;
  const [copy] = useState(() => (!existing && copyFrom ? copyDoc(copyFrom.doc) : null));
  const [customer, setCustomer] = useState<PickedCustomer | null>(copy ? copy.customer : doc?.contact_id ? { id: doc.contact_id, full_name: doc.contact_name ?? "Customer", email: doc.contact_email } : null);
  const [currency, setCurrency] = useState(copy?.currency ?? doc?.currency ?? workspaceCurrency);
  const [items, setItems] = useState<LineItem[]>(copy && copy.items.length > 0 ? copy.items : doc && doc.items.length > 0 ? doc.items.map((it) => ({ ...it })) : [{ ...BLANK_ITEM }]);
  const [notes, setNotes] = useState(copy?.notes ?? doc?.notes ?? "");
  const originalDate = toDateInput(existing?.kind === "quote" ? existing.doc.valid_until : existing?.kind === "invoice" ? existing.doc.due_at : null);
  const [date, setDate] = useState(originalDate);
  const originalTerms = invoiceDoc?.terms_days != null ? String(invoiceDoc.terms_days) : "";
  const [terms, setTerms] = useState(originalTerms);
  const [addWork, setAddWork] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { rates, inclusive, rounding } = useTaxRates();
  const totalOpts = useMemo(() => ({ inclusive, rounding }), [inclusive, rounding]);
  const totals = useDocTotals(items, rates, totalOpts);
  // Pre-select the default catalogue rate on the first blank line once rates arrive (new documents only).
  useEffect(() => {
    if (existing) return;
    const def = rates.find((r) => r.is_default);
    if (!def) return;
    setItems((prev) => (prev.length === 1 && !prev[0].description && !prev[0].tax_rate_id ? [{ ...prev[0], tax_rate_id: def.id }] : prev));
  }, [rates, existing]);
  // A copy is checked against today's tax rates and price list before it can be created.
  const [catalogue, setCatalogue] = useState<CopyCatalogue | null>(null);
  const [checkRemarks, setCheckRemarks] = useState<string[]>([]);
  const [keepPrices, setKeepPrices] = useState(false);
  useEffect(() => {
    if (!copy) return;
    const ctrl = new AbortController();
    void readCatalogue(linkedProductIds(copy.items), ctrl.signal).then((now) => {
      if (ctrl.signal.aborted) return;
      setCheckRemarks(checkCopiedLines(copy.items, now).remarks);
      setItems((prev) => checkCopiedLines(prev, now).items);
      setCatalogue(now);
    });
    return () => ctrl.abort();
  }, [copy]);
  const checking = Boolean(copy) && !catalogue;
  const newPrices = catalogue && !keepPrices ? priceChanges(items, catalogue.products, currency) : [];
  const remarks = copy ? [...copy.remarks, ...checkRemarks] : [];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving || checking) return;
    setSaving(true);
    setError(null);
    try {
      const clean = items.filter((it) => it.description.trim());
      if (!linesLocked && clean.length === 0 && !addWork) throw new Error("Add at least one line item.");
      if (!existing) {
        const { path, method, body } = newDocRequest(kind, { contactId: customer?.id ?? null, currency, items: clean, notes, date, terms, termsText: copy?.terms_text });
        const r = await api<{ quote?: Quote; invoice?: Invoice }>(path, { method, body: JSON.stringify(body) });
        onSaved(`Created ${r.quote?.number ?? r.invoice?.number ?? kind}.`, addWork ? r.invoice : undefined);
        return;
      }
      // An edit sends what changed. The lines go only when they, the customer or the currency changed, because sending them
      // works the tax out again at today's rates: a new note or due date must not move the total of a document already sent.
      const patch: Record<string, unknown> = {};
      if ((customer?.id ?? null) !== (doc?.contact_id ?? null)) patch.contact_id = customer?.id ?? null;
      if (currency !== doc?.currency) patch.currency = currency;
      const linesChanged = "contact_id" in patch || "currency" in patch || JSON.stringify(clean) !== JSON.stringify(doc?.items ?? []);
      if (!linesLocked && linesChanged) {
        if (paid > 0 && totals.total_minor < paid) throw new Error(`The new total is less than the ${fmtMoney(paid, currency)} already paid. Refund the difference first, or keep the total at ${fmtMoney(paid, currency)} or more.`);
        patch.items = clean;
        // Which lines this edit started from: when someone added to them meanwhile, the save is refused instead of dropping theirs.
        if (invoiceDoc) patch.expected_lines_version = invoiceDoc.lines_version;
      }
      if ((notes || null) !== (doc?.notes ?? null)) patch.notes = notes || null;
      if (date !== originalDate && (date || kind === "quote")) patch[kind === "quote" ? "valid_until" : "due_at"] = date ? new Date(date + "T23:59:59").toISOString() : null;
      if (kind === "invoice" && terms !== originalTerms) patch.terms_days = terms === "" ? null : Number(terms);
      await api(`/api/${kind === "quote" ? "quotes" : "invoices"}/${doc?.id}`, { method: "PATCH", body: JSON.stringify(patch) });
      onSaved(`Updated ${doc?.number}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : existing ? "Could not save the changes." : "Could not create.");
      if (existing) onEditFailed?.();
    } finally {
      setSaving(false);
    }
  }

  const title = existing ? `Edit ${kind} ${doc?.number}` : `New ${kind}${copy ? ` (copied from ${copy.from})` : ""}`;
  return (
    <Dialog title={title} onClose={onClose} size="lg">
      <form onSubmit={submit} className="space-y-4">
        {error && (
          <Banner tone="error" onDismiss={() => setError(null)}>
            {error}
          </Banner>
        )}
        {existing && kind === "quote" && ["sent", "viewed"].includes(existing.doc.status) && (
          <Banner tone="info">This quote was already sent. After you save, send it again so the customer sees the new version; a code they were sent for the old one stops working.</Banner>
        )}
        {invoiceDoc && paid > 0 && (
          <Banner tone="info">{fmtMoney(paid, invoiceDoc.currency)} has already been paid on this invoice, so its total cannot go below that.</Banner>
        )}
        {linesLocked && <Banner tone="info">A credit note was issued on this invoice, so its lines and currency are fixed. You can still change the customer, due date and notes.</Banner>}
        {copy && (
          <Banner tone="info">
            <p>{copy.from} stays as it is. Dates, files and payments are not copied.</p>
            {remarks.length > 0 && (
              <ul className="mt-1.5 list-disc space-y-1 ps-4">
                {remarks.map((text) => <li key={text}>{text}</li>)}
              </ul>
            )}
          </Banner>
        )}
        {newPrices.length > 0 && (
          <Banner tone="info" onDismiss={() => setKeepPrices(true)}>
            <p>{newPrices.length === 1 ? "One line has" : `${newPrices.length} lines have`} a different price in your price list today:</p>
            <ul className="mt-1.5 list-disc space-y-1 ps-4">
              {newPrices.slice(0, 5).map((c, n) => <li key={n}>{c.name}: {fmtMoney(c.from_minor, currency)} is now {fmtMoney(c.to_minor, currency)}</li>)}
              {newPrices.length > 5 && <li>and {newPrices.length - 5} more</li>}
            </ul>
            <Button type="button" size="sm" variant="outline" touch className="mt-2" onClick={() => setItems((prev) => (catalogue ? withCurrentPrices(prev, catalogue.products, currency) : prev))}>Update prices from the price list</Button>
          </Banner>
        )}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Customer" className="sm:col-span-2">
            <CustomerPicker value={customer} onChange={setCustomer} />
          </Field>
          <Field label="Currency" hint={currencyLocked ? "Fixed once money is involved" : "e.g. USD, GBP, INR"}>
            <Input value={currency} maxLength={3} autoCapitalize="characters" disabled={currencyLocked} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
          </Field>
          <Field label={kind === "quote" ? "Valid until" : "Due date"} className={kind === "quote" ? "sm:col-span-3" : "sm:col-span-2"} hint={kind === "invoice" ? "Leave blank to use payment terms" : undefined}>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          {kind === "invoice" && (
            <Field label="Payment terms (days)" hint="Leave blank for your usual terms">
              <Input type="number" min={0} max={365} value={terms} onChange={(e) => setTerms(e.target.value)} />
            </Field>
          )}
        </div>

        {linesLocked ? (
          <ul className="divide-y divide-border rounded-lg border border-border text-sm" aria-label="Line items">
            {items.map((it, n) => (
              <li key={n} className="flex justify-between gap-3 px-3 py-2">
                <span className="min-w-0 [overflow-wrap:anywhere]">{it.description}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">{it.qty} × {fmtMoney(it.unit_minor, currency)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <LineItemsEditor items={items} onChange={setItems} rates={rates} currency={currency} catalog />
        )}
        {!existing && kind === "invoice" && <Checkbox label="Add unbilled time and expenses next" checked={addWork} onChange={(e) => setAddWork(e.target.checked)} />}

        <Field label="Notes" hint="Visible to the client">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>

        <DialogFooter start={<TotalsSummary totals={totals} currency={currency} inclusive={inclusive} />}>
          <Button type="button" variant="ghost" touch onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" touch disabled={saving || checking}>
            {(saving || checking) && spinner} {existing ? "Save changes" : checking ? "Checking prices and tax…" : `Create ${kind}`}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

/** A person records that the customer agreed to a quote by phone or in person. */
function AcceptQuoteDialog({ quote, onClose, onDone }: { quote: Quote; onClose: () => void; onDone: (msg: string) => void }) {
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const r = await api<{ invoice_id: string | null }>(`/api/quotes/${quote.id}/accept`, { method: "POST", body: JSON.stringify(note.trim() ? { note: note.trim() } : {}) });
      onDone(`Quote ${quote.number} is marked accepted.${r.invoice_id ? " A draft invoice was created for it." : ""}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not mark the quote accepted.");
      setSaving(false);
    }
  }
  return (
    <Dialog title={`Mark ${quote.number} accepted`} description={`${quote.contact_name ?? "No customer"} · ${fmtMoney(quote.total_minor, quote.currency)}`} onClose={onClose} size="md">
      <form onSubmit={submit} className="space-y-4">
        {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
        <p className="text-sm text-muted-foreground">
          Use this when the customer agreed by phone or in person. It works like an online acceptance: stock is reserved and a draft invoice is created. The signed copy shows that you recorded it, not the customer.
        </p>
        <Field label="How was it agreed?" hint="Optional. Shown on the signed copy, e.g. “by phone on Monday”.">
          <Input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <DialogFooter>
          <Button type="button" variant="ghost" touch onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" touch disabled={saving}>{saving && spinner} Mark accepted</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
