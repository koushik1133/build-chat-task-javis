"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Building2, CalendarDays, CalendarPlus, FilePlus2, FileText, Inbox, LifeBuoy, Loader2, Mail, NotebookPen, Phone, Receipt, ScanLine, ShoppingCart, UserRound } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { PageContainer } from "@/components/page-container";
import { Button } from "@/components/ui/button";
import { Banner, ErrorState, Skeleton } from "@/components/ui/feedback";
import { Pill, type Tone } from "@/components/ui/pill";
import { BookDialog, type BookChoice } from "@/components/crm/book-dialog";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { fmtMoney } from "@/lib/money/format";
import { dialable } from "@/lib/leads/parse";
import type { HistoryItem, HistoryKind, HistoryTotals } from "@/lib/crm/history";

/**
 * A customer's record: who they are, how to reach them, and everything that happened with them (enquiries, quotes,
 * bookings, orders, till sales, invoices, support tickets, notes), newest first, with the next step one click away.
 */

interface Contact {
  id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  role: string | null;
  tags: string[];
  lifecycle: string;
  notes: string | null;
  last_contact: string | null;
  created_at: string;
}
interface Payload {
  contact: Contact;
  history: HistoryItem[];
  totals: HistoryTotals;
  can: { quote: boolean; booking: boolean; edit: boolean; statement?: boolean };
}

const KIND: Record<HistoryKind, { label: string; icon: LucideIcon; tone: Tone }> = {
  enquiry: { label: "Enquiry", icon: Inbox, tone: "info" },
  form: { label: "Form", icon: FileText, tone: "neutral" },
  note: { label: "Note", icon: NotebookPen, tone: "neutral" },
  quote: { label: "Quote", icon: FilePlus2, tone: "violet" },
  invoice: { label: "Invoice", icon: Receipt, tone: "warning" },
  booking: { label: "Booking", icon: CalendarDays, tone: "accent" },
  order: { label: "Order", icon: ShoppingCart, tone: "success" },
  sale: { label: "Till sale", icon: ScanLine, tone: "success" },
  ticket: { label: "Support", icon: LifeBuoy, tone: "danger" },
};

/** Status words arrive as stored codes ("partially_paid"); notes and enquiries are the customer's own text. */
function plainDetail(h: HistoryItem): string | null {
  if (!h.detail || h.kind === "note" || h.kind === "enquiry") return h.detail;
  const text = h.detail.replace(/_/g, " ").replace("Paid in part or full (partially paid)", "Part paid").replace("Paid in part or full (paid)", "Paid");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const LIFECYCLE_TONE: Record<string, Tone> = { lead: "info", prospect: "warning", customer: "success", churned: "danger", donor: "violet", patient: "accent", student: "accent" };
const btn = "inline-flex min-h-11 items-center gap-1.5 rounded-md border border-border px-3 text-sm font-medium hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9";

export default function CustomerRecordPage() {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string; href?: string; label?: string } | null>(null);
  const [busy, setBusy] = useState<"quote" | "booking" | "statement" | null>(null);
  const [booking, setBooking] = useState(false);
  const [bookingError, setBookingError] = useState<string | null>(null);

  const confirm = useConfirm();

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/crm/contacts/${encodeURIComponent(id)}/history`, { cache: "no-store" });
      if (res.status === 404) throw new Error("That customer was not found. They may have been deleted.");
      if (res.status === 403) throw new Error("Your role cannot view customers.");
      if (!res.ok) throw new Error("Could not load this customer.");
      setData((await res.json()) as Payload);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load this customer.");
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(to: "quote" | "booking", choice?: BookChoice) {
    setBusy(to);
    setNotice(null);
    setBookingError(null);
    try {
      const res = await fetch(`/api/crm/contacts/${encodeURIComponent(id)}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(to === "quote" ? { to } : { to, booking: { startsAt: choice?.startsAt, bookingTypeId: choice?.bookingTypeId ?? null } }),
      });
      const d = (await res.json().catch(() => null)) as { detail?: string; error?: string; href?: string; quote?: { number: string } } | null;
      if (!res.ok) {
        const text = d?.detail ?? (d?.error === "forbidden" ? "Your role cannot do that." : "Could not do that. Try again.");
        if (to === "booking") setBookingError(text);
        else setNotice({ tone: "error", text });
        return;
      }
      setBooking(false);
      setNotice({ tone: "success", text: to === "quote" ? `Draft quote ${d?.quote?.number ?? ""} started.`.replace("  ", " ") : "Booked in.", href: d?.href, label: to === "quote" ? "Open quotes" : "Open calendar" });
      await load();
    } catch {
      const text = "Could not do that. Check your connection and try again.";
      if (to === "booking") setBookingError(text);
      else setNotice({ tone: "error", text });
    } finally {
      setBusy(null);
    }
  }

  async function emailStatement(to: string) {
    if (!(await confirm({ title: "Email a statement?", body: `${to} gets what they still have to pay on their open invoices and a link to pay online.`, confirmLabel: "Email statement" }))) return;
    setBusy("statement");
    setNotice(null);
    try {
      const res = await fetch(`/api/crm/contacts/${encodeURIComponent(id)}/statement`, { method: "POST" });
      const d = (await res.json().catch(() => null)) as { detail?: string; error?: string; to?: string } | null;
      if (!res.ok) setNotice({ tone: "error", text: d?.detail ?? (d?.error === "forbidden" ? "Your role cannot do that." : "Could not send the statement. Try again.") });
      else setNotice({ tone: "success", text: `Statement emailed to ${d?.to ?? to}.` });
    } catch {
      setNotice({ tone: "error", text: "Could not send the statement. Check your connection and try again." });
    } finally {
      setBusy(null);
    }
  }

  if (error && !data) {
    return (
      <PageContainer wide title="Customer">
        <ErrorState message={error} onRetry={() => void load()} />
        <p className="mt-4"><Link href="/crm" className="text-sm underline underline-offset-2">Back to customers</Link></p>
      </PageContainer>
    );
  }
  if (!data) {
    return (
      <PageContainer wide title="Customer">
        <div className="space-y-3" role="status" aria-busy="true">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-48 w-full" />
          <span className="sr-only">Loading customer…</span>
        </div>
      </PageContainer>
    );
  }

  const c = data.contact;
  const paid = Object.entries(data.totals.paid);

  return (
    <PageContainer
      wide
      title={c.full_name}
      description={[c.company, c.role].filter(Boolean).join(" · ") || undefined}
      icon={<UserRound className="h-5 w-5" aria-hidden />}
      eyebrow={<Link href="/crm" className="inline-flex min-h-11 items-center gap-1 text-xs text-muted-foreground hover:text-foreground sm:min-h-0"><ArrowLeft className="h-3.5 w-3.5 rtl:rotate-180" aria-hidden /> All customers</Link>}
      actions={
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" touch disabled={!data.can.quote || busy !== null} onClick={() => void act("quote")}>
            {busy === "quote" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <FilePlus2 className="h-4 w-4" aria-hidden />} Make a quote
          </Button>
          <Button touch disabled={!data.can.booking || busy !== null} onClick={() => { setBookingError(null); setBooking(true); }}>
            <CalendarPlus className="h-4 w-4" aria-hidden /> Book them in
          </Button>
        </div>
      }
    >
      {notice && (
        <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>
          {notice.text}
          {notice.href && <Link href={notice.href} className="ms-2 font-medium underline underline-offset-2">{notice.label}</Link>}
        </Banner>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <section aria-labelledby="who-heading" className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5 lg:col-span-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="who-heading" className="text-sm font-semibold">Details</h2>
            <Pill tone={LIFECYCLE_TONE[c.lifecycle] ?? "neutral"} className="capitalize">{c.lifecycle}</Pill>
          </div>
          <div className="flex flex-wrap gap-2">
            {c.phone && (
              <a href={`tel:${dialable(c.phone)}`} className={btn} aria-label={`Call ${c.phone}`}><Phone className="h-4 w-4" aria-hidden /> <bdi dir="ltr">{c.phone}</bdi></a>
            )}
            {c.email && (
              <a href={`mailto:${c.email}`} className={btn} aria-label={`Email ${c.email}`}><Mail className="h-4 w-4" aria-hidden /> <span className="min-w-0 truncate">{c.email}</span></a>
            )}
            {!c.phone && !c.email && <p className="text-sm text-muted-foreground">No phone or email on file.</p>}
          </div>
          {c.company && <p className="flex items-center gap-2 text-sm"><Building2 className="h-4 w-4 text-muted-foreground" aria-hidden /> {c.company}</p>}
          {c.tags.length > 0 && (
            <ul className="flex flex-wrap gap-1" aria-label="Tags">
              {c.tags.map((t) => <li key={t} className="rounded bg-secondary px-1.5 py-0.5 text-xs text-muted-foreground">{t}</li>)}
            </ul>
          )}
          {c.notes && <p className="whitespace-pre-wrap rounded-md bg-muted/50 p-3 text-sm">{c.notes}</p>}
          <dl className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg bg-secondary/50 p-2"><dd className="text-lg font-semibold tabular-nums">{data.totals.quotes}</dd><dt className="text-xs text-muted-foreground">Quotes</dt></div>
            <div className="rounded-lg bg-secondary/50 p-2"><dd className="text-lg font-semibold tabular-nums">{data.totals.bookings}</dd><dt className="text-xs text-muted-foreground">Bookings</dt></div>
            <div className="rounded-lg bg-secondary/50 p-2"><dd className="text-lg font-semibold tabular-nums">{data.totals.invoices}</dd><dt className="text-xs text-muted-foreground">Invoices</dt></div>
          </dl>
          {paid.length > 0 && (
            <p className="text-sm">
              <span className="text-muted-foreground">Paid so far: </span>
              <span className="font-semibold">{paid.map(([cur, minor]) => fmtMoney(minor, cur)).join(" + ")}</span>
            </p>
          )}
          <a href={`/api/crm/contacts/${encodeURIComponent(c.id)}/statement?format=pdf`} target="_blank" rel="noopener" className={btn}>
            <FileText className="h-4 w-4" aria-hidden /> Statement (PDF)
          </a>
          {data.can.statement && c.email && (
            <Button variant="outline" touch disabled={busy !== null} className="ms-2" onClick={() => void emailStatement(c.email ?? "")}>
              {busy === "statement" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Mail className="h-4 w-4" aria-hidden />} Email statement
            </Button>
          )}
        </section>

        <section aria-labelledby="history-heading" className="min-w-0 rounded-xl border border-border bg-card p-4 sm:p-5 lg:col-span-2">
          <h2 id="history-heading" className="mb-3 text-sm font-semibold">History</h2>
          {data.history.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Nothing yet. Quotes, bookings, orders and payments for this customer show up here as they happen.</p>
          ) : (
            <ol className="divide-y divide-border">
              {data.history.map((h) => {
                const k = KIND[h.kind];
                const Icon = k.icon;
                const inner = (
                  <>
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-secondary text-muted-foreground" aria-hidden><Icon className="h-4 w-4" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium break-words">{h.title}</span>
                        <Pill tone={k.tone}>{k.label}</Pill>
                      </span>
                      {h.detail && <span className="block break-words text-xs text-muted-foreground">{plainDetail(h)}</span>}
                    </span>
                    <span className="shrink-0 text-end text-xs text-muted-foreground">
                      {h.amount_minor != null && h.currency && <span className="block font-medium tabular-nums text-foreground">{fmtMoney(h.amount_minor, h.currency)}</span>}
                      {new Date(h.at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
                    </span>
                  </>
                );
                return (
                  <li key={`${h.kind}:${h.id}`}>
                    {h.href ? (
                      <Link href={h.href} className="flex min-h-11 items-start gap-3 rounded-md px-1 py-3 hover:bg-secondary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{inner}</Link>
                    ) : (
                      <div className="flex items-start gap-3 px-1 py-3">{inner}</div>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </div>

      {booking && <BookDialog who={c.full_name} busy={busy === "booking"} error={bookingError} onClose={() => setBooking(false)} onConfirm={(ch) => void act("booking", ch)} />}
    </PageContainer>
  );
}
