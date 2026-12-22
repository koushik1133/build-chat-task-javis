"use client";

import { confirmDialog } from "@/components/ui/confirm-dialog";
import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Link2, Loader2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner, Empty, ErrorState, SkeletonList } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { Pill, StatusPill } from "@/components/ui/pill";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { api } from "@/components/finance/shared";
import { fmtDate } from "@/lib/money/format";
import { fmtMinorMoney as fmtMoney } from "@/lib/money/minor";
import { cn } from "@/lib/utils";
import { REIMBURSEMENT_METHODS } from "@/lib/spend/types.shared";
import type { CardTxnDTO, ClaimDTO, ReimbursementDTO, ReimbursementMethod } from "@/lib/spend/types";
import { PolicyEditor } from "./policy-editor";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

type Sub = "pay" | "cards" | "analytics" | "policy";
const METHOD_LABEL: Record<ReimbursementMethod, string> = { bank_transfer: "Bank transfer", payroll: "Next payroll", cash: "Cash" };

interface Bucket {
  key: string;
  label: string;
  currency: string;
  total_minor: number;
  count: number;
}
interface Analytics {
  from: string;
  to: string;
  by_category: Bucket[];
  by_staff: Bucket[];
  by_project: Bucket[];
  pipeline: Array<{ status: string; currency: string; total_minor: number; claims: number }>;
}

export function FinancePanel({ onOpen, version, onChanged }: { onOpen: (id: string) => void; version: number; onChanged: () => void }) {
  const [sub, setSub] = useState<Sub>("pay");
  return (
    <div>
      <Tabs
        id="spend-fin"
        label="Finance"
        value={sub}
        onChange={setSub}
        className="mb-4 w-fit max-w-full overflow-x-auto"
        tabs={[
          { id: "pay", label: "To pay" },
          { id: "cards", label: "Card matching" },
          { id: "analytics", label: "Analytics" },
          { id: "policy", label: "Policy" },
        ]}
      />
      <TabPanel id="spend-fin" value="pay" className={cn(sub !== "pay" && "hidden")}>
        {sub === "pay" && <PayTab onOpen={onOpen} version={version} onChanged={onChanged} />}
      </TabPanel>
      <TabPanel id="spend-fin" value="cards" className={cn(sub !== "cards" && "hidden")}>
        {sub === "cards" && <CardsTab onChanged={onChanged} />}
      </TabPanel>
      <TabPanel id="spend-fin" value="analytics" className={cn(sub !== "analytics" && "hidden")}>
        {sub === "analytics" && <AnalyticsTab />}
      </TabPanel>
      <TabPanel id="spend-fin" value="policy" className={cn(sub !== "policy" && "hidden")}>
        {sub === "policy" && <PolicyEditor />}
      </TabPanel>
    </div>
  );
}

/* ───────────────────────── to pay + batches ───────────────────────── */

function PayTab({ onOpen, version, onChanged }: { onOpen: (id: string) => void; version: number; onChanged: () => void }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const [claims, setClaims] = useState<ClaimDTO[] | null>(null);
  const [batches, setBatches] = useState<ReimbursementDTO[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [method, setMethod] = useState<ReimbursementMethod>("bank_transfer");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [c, b] = await Promise.all([api<{ claims: ClaimDTO[] }>("/api/spend/claims?view=finance&status=approved&reimbursable=1&limit=200"), api<{ batches: ReimbursementDTO[] }>("/api/spend/reimbursements")]);
      setClaims(c.claims);
      setBatches(b.batches);
      setPicked(new Set());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load payouts");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, version]);

  async function batch() {
    setBusy("batch");
    setNotice(null);
    try {
      await api("/api/spend/reimbursements", { method: "POST", body: JSON.stringify({ claim_ids: [...picked], method }) });
      setNotice({ tone: "success", text: "Payment to staff prepared. Download the CSV for your bank, then mark it paid." });
      await load();
      onChanged();
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "Could not create the batch" });
    } finally {
      setBusy(null);
    }
  }

  async function markPaid(id: string, total: string) {
    // It closes the claims in it and cannot be taken back here.
    if (!(await confirmDialog({ title: `Mark ${total} as paid?`, body: "Do this once the money has left your account. The claims in this payment are then closed as paid.", confirmLabel: "Mark paid" }))) return;
    setBusy(id);
    setNotice(null);
    try {
      await api(`/api/spend/reimbursements/${id}`, { method: "POST", body: JSON.stringify({ action: "mark_paid" }) });
      setNotice({ tone: "success", text: "Marked paid. The claims in it are now closed as paid." });
      await load();
      onChanged();
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "Could not mark paid" });
    } finally {
      setBusy(null);
    }
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (claims === null) return <SkeletonList count={3} label="Loading payouts…" />;
  const pickedTotal = claims.filter((c) => picked.has(c.id)).reduce((s, c) => s + c.reimbursable_minor, 0);
  const currency = claims.find((c) => picked.has(c.id))?.currency ?? claims[0]?.currency ?? workspaceCurrency;
  return (
    <div className="space-y-5">
      {notice && (
        <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Banner>
      )}
      <section aria-labelledby="topay-h">
        <h3 id="topay-h" className="mb-2 text-sm font-semibold">
          Approved, waiting for payment
        </h3>
        {claims.length === 0 ? (
          <Empty title="Nothing to pay" text="Approved claims with money owed to the claimant appear here." />
        ) : (
          <>
            <ul className="space-y-2">
              {claims.map((c) => (
                <li key={c.id} className="flex items-center gap-3 rounded-xl border border-border bg-card p-3">
                  <Checkbox
                    label={<span className="sr-only">Select {c.title}</span>}
                    checked={picked.has(c.id)}
                    onChange={(e) =>
                      setPicked((p) => {
                        const n = new Set(p);
                        if (e.target.checked) n.add(c.id);
                        else n.delete(c.id);
                        return n;
                      })
                    }
                  />
                  <button type="button" onClick={() => onOpen(c.id)} className="min-w-0 flex-1 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <span className="block truncate text-sm font-medium">{c.title}</span>
                    <span className="block text-xs text-muted-foreground">
                      {c.staff_name ?? "—"} · approved {fmtDate(c.approved_at)}
                    </span>
                  </button>
                  <span className="shrink-0 text-sm font-semibold tabular-nums">{fmtMoney(c.reimbursable_minor, c.currency)}</span>
                </li>
              ))}
            </ul>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
              <Field label="Pay by" className="sm:w-56">
                <Select id="payout-method" value={method} onChange={(e) => setMethod(e.target.value as ReimbursementMethod)}>
                  {REIMBURSEMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {METHOD_LABEL[m]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button type="button" touch disabled={picked.size === 0 || busy === "batch"} onClick={() => void batch()}>
                {busy === "batch" && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}
                Prepare payment ({picked.size}) · {fmtMoney(pickedTotal, currency)}
              </Button>
            </div>
          </>
        )}
      </section>

      <section aria-labelledby="batches-h">
        <h3 id="batches-h" className="mb-2 text-sm font-semibold">
          Payments to staff
        </h3>
        {batches.length === 0 ? (
          <p className="text-sm text-muted-foreground">None yet.</p>
        ) : (
          <TableScroller label="Payments to staff">
            <table className="w-full min-w-[560px] text-sm">
              <thead className={THEAD}>
                <tr>
                  <th className={TH}>Created</th>
                  <th className={TH}>Method</th>
                  <th className={TH}>Claims</th>
                  <th className={cn(TH, "text-end")}>Total</th>
                  <th className={TH}>Status</th>
                  <th className={TH}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id} className="border-t border-border">
                    <td className="px-3 py-2">{fmtDate(b.created_at)}</td>
                    <td className="px-3 py-2">{METHOD_LABEL[b.method]}</td>
                    <td className="px-3 py-2 tabular-nums">{b.claim_count}</td>
                    <td className="px-3 py-2 text-end tabular-nums">{fmtMoney(b.total_minor, b.currency)}</td>
                    <td className="px-3 py-2">
                      <StatusPill status={b.status} map={{ scheduled: "warning", paid: "success" }} label={b.status === "paid" ? `Paid ${fmtDate(b.paid_at)}` : "Scheduled"} />
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex justify-end gap-1">
                        <a href={`/api/spend/reimbursements/${b.id}?format=csv`} className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-2 text-xs font-medium hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                          <Download className="h-3.5 w-3.5" aria-hidden /> CSV
                        </a>
                        {b.status === "scheduled" && (
                          <Button type="button" size="sm" disabled={busy === b.id} onClick={() => void markPaid(b.id, fmtMoney(b.total_minor, b.currency))}>
                            Mark paid
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroller>
        )}
      </section>
    </div>
  );
}

/* ───────────────────────── card matching ───────────────────────── */

function CardsTab({ onChanged }: { onChanged: () => void }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const [txns, setTxns] = useState<CardTxnDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [currency, setCurrency] = useState(workspaceCurrency);
  const [dayFirst, setDayFirst] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [suggest, setSuggest] = useState<{ txn: string; items: Array<{ item_id: string; score: number; merchant: string | null; spent_on: string; amount_minor: number }> } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setTxns((await api<{ transactions: CardTxnDTO[] }>("/api/spend/cards")).transactions);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load card transactions");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function importFile(file: File | undefined) {
    if (!file) return;
    setBusy("import");
    setNotice(null);
    try {
      const csv = await file.text();
      const r = await api<{ result: { inserted: number; duplicates: number; matched: number; skipped: number; errors: Array<{ row: number; error: string }> } }>("/api/spend/cards", { method: "POST", body: JSON.stringify({ csv, currency, day_first: dayFirst }) });
      const x = r.result;
      setNotice({ tone: "success", text: `${x.inserted} new transaction${x.inserted === 1 ? "" : "s"}, ${x.matched} matched automatically${x.duplicates ? `, ${x.duplicates} already imported` : ""}${x.skipped ? `, ${x.skipped} credits skipped` : ""}${x.errors.length ? `, ${x.errors.length} unreadable rows` : ""}.` });
      await load();
      onChanged();
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "Import failed" });
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function act(id: string, body: Record<string, unknown>, ok: string) {
    setBusy(id);
    setNotice(null);
    try {
      await api(`/api/spend/cards/${id}`, { method: "POST", body: JSON.stringify(body) });
      setNotice({ tone: "success", text: ok });
      setSuggest(null);
      await load();
      onChanged();
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "That didn't work" });
    } finally {
      setBusy(null);
    }
  }

  async function showSuggestions(id: string) {
    try {
      const r = await api<{ suggestions: Array<{ item_id: string; score: number; merchant: string | null; spent_on: string; amount_minor: number }> }>(`/api/spend/cards/${id}`);
      setSuggest({ txn: id, items: r.suggestions });
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "Could not load suggestions" });
    }
  }

  return (
    <div className="space-y-4">
      <section aria-label="Import statement" className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 sm:flex-row sm:items-end">
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-semibold">Import a card statement (CSV)</p>
          <p className="text-xs text-muted-foreground">Needs date, merchant/description and amount columns. Lines that match a claimed receipt are linked and stop counting as owed to the claimant.</p>
        </div>
        <Field label="Currency" className="w-24">
          <Input id="card-ccy" value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
        </Field>
        <Checkbox label="Dates are day-first" checked={dayFirst} onChange={(e) => setDayFirst(e.target.checked)} />
        <input ref={fileRef} type="file" accept=".csv,text/csv" className="sr-only" aria-label="Card statement CSV" onChange={(e) => void importFile(e.target.files?.[0])} />
        <Button type="button" touch disabled={busy === "import"} onClick={() => fileRef.current?.click()}>
          {busy === "import" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Upload className="h-4 w-4" aria-hidden />} Import CSV
        </Button>
      </section>
      {notice && (
        <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Banner>
      )}
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : txns === null ? (
        <SkeletonList count={3} label="Loading transactions…" />
      ) : txns.length === 0 ? (
        <Empty title="No card transactions" text="Import a statement to match company-card spend against claims." />
      ) : (
        <ul className="space-y-2">
          {txns.map((t) => (
            <li key={t.id} className="rounded-xl border border-border bg-card p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{t.merchant}</p>
                  <p className="text-xs text-muted-foreground">
                    {fmtDate(t.posted_on)}
                    {t.card_last4 ? ` · •••• ${t.card_last4}` : ""}
                  </p>
                  <div className="mt-1">
                    <StatusPill status={t.status} map={{ unmatched: "warning", matched: "success", ignored: "neutral" }} label={t.status === "matched" ? `Matched${t.match_score ? ` (${t.match_score})` : ""}` : t.status === "ignored" ? "Ignored" : "Unmatched"} />
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <span className="text-sm font-semibold tabular-nums">{fmtMoney(t.amount_minor, t.currency)}</span>
                  <div className="flex gap-1">
                    {t.status === "unmatched" && (
                      <>
                        <Button type="button" size="sm" variant="outline" onClick={() => void showSuggestions(t.id)}>
                          <Link2 className="h-3.5 w-3.5" aria-hidden /> Match
                        </Button>
                        <Button type="button" size="sm" variant="ghost" disabled={busy === t.id} onClick={() => void act(t.id, { action: "ignore" }, "Ignored.")}>
                          Ignore
                        </Button>
                      </>
                    )}
                    {t.status !== "unmatched" && (
                      <Button type="button" size="sm" variant="ghost" disabled={busy === t.id} onClick={() => void act(t.id, { action: "unmatch" }, "Back to unmatched.")}>
                        Undo
                      </Button>
                    )}
                  </div>
                </div>
              </div>
              {suggest?.txn === t.id && (
                <div className="mt-2 border-t border-border pt-2">
                  {suggest.items.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No claim line with this exact amount within 5 days.</p>
                  ) : (
                    <ul className="space-y-1">
                      {suggest.items.map((s) => (
                        <li key={s.item_id} className="flex items-center justify-between gap-2 text-xs">
                          <span className="min-w-0 truncate">
                            {s.merchant ?? "Receipt"} · {fmtDate(s.spent_on)} · <Pill tone={s.score >= 75 ? "success" : "warning"}>score {s.score}</Pill>
                          </span>
                          <Button type="button" size="sm" disabled={busy === t.id} onClick={() => void act(t.id, { action: "match", item_id: s.item_id }, "Matched.")}>
                            Link
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ───────────────────────── analytics ───────────────────────── */

function BucketTable({ title, rows }: { title: string; rows: Bucket[] }) {
  const max = Math.max(1, ...rows.map((r) => r.total_minor));
  return (
    <section aria-label={title} className="rounded-2xl border border-border bg-card p-4">
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No approved spend in this period.</p>
      ) : (
        <ul className="space-y-2">
          {rows.slice(0, 12).map((r) => (
            <li key={`${r.key}-${r.currency}`} className="text-sm">
              <div className="flex justify-between gap-2">
                <span className="truncate">{r.label}</span>
                <span className="shrink-0 tabular-nums">{fmtMoney(r.total_minor, r.currency)}</span>
              </div>
              <div className="mt-1 h-1.5 rounded-full bg-secondary" aria-hidden>
                <div className="h-1.5 rounded-full bg-primary" style={{ width: `${Math.max(2, Math.round((r.total_minor / max) * 100))}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function AnalyticsTab() {
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setData((await api<{ analytics: Analytics }>("/api/spend/analytics")).analytics);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load analytics");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return <SkeletonList count={3} label="Loading analytics…" />;
  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        Approved spend {fmtDate(data.from)} – {fmtDate(data.to)}.
        {data.pipeline.map((p) => ` ${p.claims} ${p.status === "submitted" ? "awaiting approval" : "awaiting payment"} (${fmtMoney(p.total_minor, p.currency)}).`).join("")}
      </p>
      <div className="grid gap-4 lg:grid-cols-3">
        <BucketTable title="By category" rows={data.by_category} />
        <BucketTable title="By person" rows={data.by_staff} />
        <BucketTable title="By project" rows={data.by_project} />
      </div>
    </div>
  );
}
