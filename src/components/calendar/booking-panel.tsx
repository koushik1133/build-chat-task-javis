"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { ArrowRightLeft, Ban, CheckCircle2, Mail, MapPin, Phone, Receipt, UserX, Wrench } from "lucide-react";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { StatusPill, type Tone } from "@/components/ui/pill";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { api } from "@/components/finance/shared";
import { fmtMinorMoney } from "@/lib/money/minor";
import { instantToZonedWall, zonedWallToInstant } from "@/lib/calendar/zoned";
import { canMoveJob, moveNotice, requestMove } from "@/lib/calendar/move-request";
import type { BookingBilling } from "@/lib/calendar/booking-invoice";
import { BookingInvoiceDialog } from "./booking-invoice-dialog";

const STATUS_TONE: Record<string, Tone> = { confirmed: "info", completed: "success", cancelled: "neutral", no_show: "warning" };

interface Detail {
  booking: { id: string; name: string; email: string | null; phone: string | null; starts_at: string; ends_at: string; status: string; notes: string | null; source: string };
  detail: {
    service: string;
    price_minor: number | null;
    currency: string | null;
    timezone: string;
    contact: { id: string; full_name: string; email: string | null; phone: string | null } | null;
    site_address: unknown;
    address_text: string;
    job: { id: string; number: string; status: string } | null;
    billing: BookingBilling | null;
    can_invoice: boolean;
  };
}

/**
 * Booking detail for staff: who, when, where, notes and status, with the actions that were hidden behind hover before:
 * Move, Done, No-show, Cancel, Create job and Invoice. Every action is a labelled button that works with a keyboard or
 * a finger (no hover needed).
 */
const SOURCE_LABELS: Record<string, string> = { manual: "Added by your team", public: "Online booking", agent: "AI receptionist", portal: "Customer portal" };
/** Where a booking came from, in words. */
export const sourceLabel = (source: string) => SOURCE_LABELS[source] ?? source;

export function BookingPanel({ bookingId, canEdit, onClose, onChanged }: { bookingId: string; canEdit: boolean; onClose: () => void; onChanged: (message?: string) => void }) {
  const headingId = useId();
  const confirm = useConfirm();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error" | "warn"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [moveDate, setMoveDate] = useState("");
  const [moveTime, setMoveTime] = useState("");
  const [moveJob, setMoveJob] = useState(true);
  const [invoiceOpen, setInvoiceOpen] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setD(await api<Detail>(`/api/bookings/${bookingId}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the booking");
    }
  }, [bookingId]);
  useEffect(() => {
    void load();
  }, [load]);

  const b = d?.booking;
  const x = d?.detail;
  const tz = x?.timezone ?? "UTC";
  const open = b?.status === "confirmed";
  const when = b ? new Intl.DateTimeFormat(undefined, { timeZone: tz, dateStyle: "full", timeStyle: "short" }).format(new Date(b.starts_at)) : "";
  const until = b ? new Intl.DateTimeFormat(undefined, { timeZone: tz, timeStyle: "short" }).format(new Date(b.ends_at)) : "";
  const phone = x?.contact?.phone ?? b?.phone ?? null;
  const email = x?.contact?.email ?? b?.email ?? null;
  const canBill = Boolean(x?.billing && x.can_invoice);

  async function patch(key: string, body: Record<string, unknown>): Promise<boolean> {
    setBusy(key);
    setNotice(null);
    try {
      await api(`/api/bookings/${bookingId}`, { method: "PATCH", body: JSON.stringify(body) });
      return true;
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "That did not work" });
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function done() {
    if (!(await patch("complete", { action: "complete" }))) return;
    await load();
    onChanged("Marked as done.");
    // A priced appointment (or one whose deposit already drafted an invoice) offers the invoice: staff choose.
    const billing = await api<{ billing: BookingBilling }>(`/api/bookings/${bookingId}/invoice`).then((r) => r.billing).catch(() => null);
    if (billing && x?.can_invoice && (billing.invoice || (billing.can_invoice && (billing.price_minor ?? 0) > 0))) setInvoiceOpen(true);
    else setNotice({ tone: "success", text: "Marked as done." });
  }

  async function noShow() {
    if (!(await confirm({ title: "Mark as a no-show?", body: `${b?.name ?? "The customer"} did not turn up. A held deposit follows the terms they agreed to.`, confirmLabel: "Mark no-show" }))) return;
    if (!(await patch("no_show", { action: "no_show" }))) return;
    await load();
    onChanged("Marked as a no-show.");
  }

  async function cancel() {
    if (!(await confirm({ title: "Cancel this booking?", body: `${b?.name ?? "The customer"} is told by email, and the time is freed.`, confirmLabel: "Cancel booking", cancelLabel: "Keep it", tone: "danger" }))) return;
    if (!(await patch("cancel", { action: "cancel" }))) return;
    await load();
    onChanged("Booking cancelled.");
  }

  function startMove() {
    if (!b) return;
    const w = instantToZonedWall(b.starts_at, tz);
    setMoveDate(w.date);
    setMoveTime(w.time);
    setMoveJob(true);
    setMoving(true);
    setNotice(null);
  }

  async function submitMove(e: React.FormEvent) {
    e.preventDefault();
    const at = zonedWallToInstant(moveDate, moveTime, tz);
    if (!at) {
      setNotice({ tone: "error", text: "Pick a date and a time." });
      return;
    }
    setBusy("move");
    setNotice(null);
    let result;
    try {
      result = await requestMove(
        (body) => fetch(`/api/bookings/${bookingId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
        { startsAt: at.toISOString(), moveJob: moveJob && canMoveJob(x?.job) },
        (warnings) =>
          confirm({
            title: "Move anyway?",
            body: (
              <ul className="list-disc space-y-1 ps-5">
                {warnings.map((w) => (
                  <li key={w.message}>{w.message}</li>
                ))}
              </ul>
            ),
            confirmLabel: "Move anyway",
            cancelLabel: "Pick another time",
          })
      );
    } catch (err) {
      setNotice({ tone: "error", text: err instanceof Error ? err.message : "That did not work" });
      return;
    } finally {
      setBusy(null);
    }
    if (!result) return;
    setMoving(false);
    await load();
    onChanged(email ? "Booking moved. The customer was emailed the new time." : "Booking moved.");
    setNotice(moveNotice({ hasEmail: Boolean(email), job: x?.job ?? null, jobMove: result.job }));
  }

  async function createJob() {
    setBusy("job");
    setNotice(null);
    try {
      const r = await api<{ job: { id: string; number: string; status: string } }>("/api/jobs/from", { method: "POST", body: JSON.stringify({ kind: "booking", id: bookingId }) });
      setD((cur) => (cur ? { ...cur, detail: { ...cur.detail, job: { id: r.job.id, number: r.job.number, status: r.job.status } } } : cur));
      setNotice({ tone: "success", text: `Job ${r.job.number} created from this booking.` });
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "Could not create the job" });
    } finally {
      setBusy(null);
    }
  }

  const invoiceLabel = x?.billing?.invoice ? `Invoice ${x.billing.invoice.number}` : "Invoice";

  return (
    <>
      <Drawer
        labelledBy={headingId}
        onClose={onClose}
        header={
          <div className="min-w-0">
            <h2 id={headingId} className="truncate text-base font-semibold">
              {b ? <bdi>{b.name}</bdi> : "Booking"}
            </h2>
            {b && (
              <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <StatusPill status={b.status} map={STATUS_TONE} label={b.status === "no_show" ? "No-show" : b.status} />
                <span>{x?.service}</span>
              </p>
            )}
          </div>
        }
        footer={
          b && canEdit ? (
            <div className="flex w-full flex-wrap gap-2">
              {open && (
                <>
                  <Button type="button" size="sm" touch variant="outline" disabled={busy !== null} onClick={startMove}>
                    <ArrowRightLeft className="h-4 w-4" aria-hidden />
                    Move
                  </Button>
                  <Button type="button" size="sm" touch disabled={busy !== null} onClick={() => void done()}>
                    <CheckCircle2 className="h-4 w-4" aria-hidden />
                    {busy === "complete" ? "Saving…" : "Done"}
                  </Button>
                  <Button type="button" size="sm" touch variant="outline" disabled={busy !== null} onClick={() => void noShow()}>
                    <UserX className="h-4 w-4" aria-hidden />
                    No-show
                  </Button>
                  <Button type="button" size="sm" touch variant="outline" disabled={busy !== null} onClick={() => void cancel()}>
                    <Ban className="h-4 w-4" aria-hidden />
                    Cancel
                  </Button>
                </>
              )}
              {canBill && (b.status === "completed" || b.status === "confirmed") && (x?.billing?.invoice || x?.billing?.can_invoice) && (
                <Button type="button" size="sm" touch variant={b.status === "completed" ? "default" : "outline"} disabled={busy !== null} onClick={() => setInvoiceOpen(true)}>
                  <Receipt className="h-4 w-4" aria-hidden />
                  {invoiceLabel}
                </Button>
              )}
            </div>
          ) : null
        }
      >
        {error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : !b || !x ? (
          <Loading label="Loading booking…" />
        ) : (
          <div className="space-y-5 text-sm">
            {notice && (
              <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-0">
                {notice.text}
              </Banner>
            )}

            <dl className="grid grid-cols-[96px_1fr] gap-x-3 gap-y-2">
              <dt className="text-muted-foreground">When</dt>
              <dd>
                {when}
                <span className="text-muted-foreground"> – {until}</span>
                <span className="block text-xs text-muted-foreground">Times in {tz}</span>
              </dd>
              <dt className="text-muted-foreground">Customer</dt>
              <dd className="space-y-1">
                <bdi className="block font-medium">{x.contact?.full_name ?? b.name}</bdi>
                {phone ? (
                  <a className="flex min-h-11 items-center gap-2 underline sm:min-h-0" href={`tel:${phone}`}>
                    <Phone className="h-4 w-4 shrink-0" aria-hidden />
                    <bdi>{phone}</bdi>
                  </a>
                ) : null}
                {email ? (
                  <a className="flex min-h-11 items-center gap-2 underline [overflow-wrap:anywhere] sm:min-h-0" href={`mailto:${email}`}>
                    <Mail className="h-4 w-4 shrink-0" aria-hidden />
                    <bdi>{email}</bdi>
                  </a>
                ) : null}
                {!phone && !email && <span className="text-muted-foreground">No phone or email on file.</span>}
              </dd>
              {x.address_text && (
                <>
                  <dt className="text-muted-foreground">Where</dt>
                  <dd>
                    <a className="flex items-start gap-2 underline" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(x.address_text)}`} target="_blank" rel="noopener noreferrer">
                      <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                      <bdi>{x.address_text}</bdi>
                    </a>
                  </dd>
                </>
              )}
              <dt className="text-muted-foreground">Notes</dt>
              <dd className="whitespace-pre-wrap">{b.notes ? <bdi>{b.notes}</bdi> : <span className="text-muted-foreground">None</span>}</dd>
              <dt className="text-muted-foreground">Booked via</dt>
              <dd>{sourceLabel(b.source)}</dd>
              {x.price_minor != null && x.price_minor > 0 && (
                <>
                  <dt className="text-muted-foreground">Price</dt>
                  <dd>{fmtMinorMoney(x.price_minor, x.currency ?? "USD")}</dd>
                </>
              )}
              {x.billing?.invoice && (
                <>
                  <dt className="text-muted-foreground">Invoice</dt>
                  <dd>
                    {x.billing.invoice.number} · <span className="capitalize">{x.billing.invoice.status.replace("_", " ")}</span>
                    {x.billing.invoice.outstanding_minor > 0 ? ` · ${fmtMinorMoney(x.billing.invoice.outstanding_minor, x.billing.invoice.currency)} owed` : ""}
                  </dd>
                </>
              )}
            </dl>

            {moving && (
              <form onSubmit={(e) => void submitMove(e)} className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2" aria-label="Move this booking">
                <p className="text-xs font-medium sm:col-span-2">Move to another time ({tz})</p>
                <Field label="New date">
                  <Input type="date" value={moveDate} onChange={(e) => setMoveDate(e.target.value)} required />
                </Field>
                <Field label="New time">
                  <Input type="time" value={moveTime} onChange={(e) => setMoveTime(e.target.value)} required />
                </Field>
                <p className="text-xs text-muted-foreground sm:col-span-2">{email ? "The customer is emailed the new time. " : "This customer has no email, so you will need to tell them. "}A time already taken by another booking or visit is refused; blocked time, leave or off hours ask you first.</p>
                {x.job && canMoveJob(x.job) && (
                  <label className="flex min-h-11 items-center gap-2 sm:col-span-2 sm:min-h-0">
                    <input type="checkbox" className="h-4 w-4" checked={moveJob} onChange={(e) => setMoveJob(e.target.checked)} />
                    <span>Move job {x.job.number} too, so its reminders follow</span>
                  </label>
                )}
                <div className="flex gap-2 sm:col-span-2">
                  <Button type="submit" size="sm" touch disabled={busy !== null}>
                    {busy === "move" ? "Moving…" : "Move booking"}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" touch onClick={() => setMoving(false)}>
                    Never mind
                  </Button>
                </div>
              </form>
            )}

            {canEdit && b.status !== "cancelled" && (
              <section aria-label="Field job">
                <h3 className="mb-2 font-semibold">Field job</h3>
                {x.job ? (
                  <p>
                    <a className="underline" href={`/dispatch?job=${encodeURIComponent(x.job.id)}`}>
                      {x.job.number}
                    </a>
                    <span className="text-muted-foreground"> · {x.job.status.replace("_", " ")}</span>
                  </p>
                ) : (
                  <Button type="button" variant="outline" size="sm" touch disabled={busy !== null} onClick={() => void createJob()}>
                    <Wrench className="h-4 w-4" aria-hidden />
                    {busy === "job" ? "Creating…" : "Create job"}
                  </Button>
                )}
              </section>
            )}
          </div>
        )}
      </Drawer>
      {invoiceOpen && b && (
        <BookingInvoiceDialog
          bookingId={b.id}
          customerName={x?.contact?.full_name ?? b.name}
          customerEmail={email}
          onClose={() => {
            setInvoiceOpen(false);
            void load();
          }}
          onChanged={() => onChanged()}
        />
      )}
    </>
  );
}
