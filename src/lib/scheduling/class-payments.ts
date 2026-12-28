import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";
import { emitEvent } from "@/lib/events/bus";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { emailText, type EmailKey } from "@/lib/i18n/email";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import type { I18nBundle } from "@/lib/i18n/public";
import { formatMoney } from "@/lib/i18n/format";
import { createInvoice, createPayLink, getInvoice, type InvoiceDTO } from "@/lib/money/invoices";
import { defaultLabourTax } from "@/lib/money/job-invoice";
import { resolveDocumentTotals } from "@/lib/money/tax-rates";
import { getWorkspaceCurrency } from "@/lib/money/workspace-currency";
import { canTakePayments } from "@/lib/payments/resolve";
import { unsettledCharge } from "@/lib/payments/charges";
import { getRule } from "@/lib/payment-plans/rules";
import { depositAmount, type DepositTerms } from "@/lib/payment-plans/pure";
import { creditDown, refundInvoice, voidUnpaid } from "@/lib/property/billing";
import { getBookingType } from "@/lib/calendar/booking";
import { orgSlugFor } from "@/lib/memberships/plans";
import { appOrigin } from "@/lib/share-tokens";
import type { CancelActor } from "./cancel-rules";
import { classMoneyBack, holdExpiry } from "./class-payments-pure";
import { calendarTimezone, fmtWhen, getSession, newToken, promoteWaitlist, sha, type SessionRow } from "./classes";

/**
 * Paying for a class online.
 *
 * The owner switches it on per class type with the same payment rule appointments use (a share of the price or
 * a fixed amount, whether it comes back, how long before, how long an unpaid place is held). Booking then takes
 * the seat at once, raises an invoice for the class and sends the customer to pay. `class_payments` (one row per
 * class booking) says where that stands:
 *
 *   awaiting -> paid                      money arrived
 *   awaiting -> released                  nothing arrived in time: the seat is given back and the invoice voided
 *   awaiting|paid -> cancelled|kept|refunded   the seat was cancelled
 *
 * Every step is claimed with a conditional UPDATE, so a payment, the sweep and a cancel cannot act twice.
 */

export type ClassPaymentStatus = "awaiting" | "paid" | "released" | "cancelled" | "kept" | "refunding" | "refunded" | "refund_failed";

interface PayRow {
  id: string;
  user_id: string;
  session_id: string;
  invoice_id: string;
  due_minor: string | number;
  currency: string;
  refundable: boolean;
  cutoff_hours: number;
  status: ClassPaymentStatus;
  hold_expires_at: string | Date | null;
}

const COLS = "id, user_id, session_id, invoice_id, due_minor, currency, refundable, cutoff_hours, status, hold_expires_at";

interface SeatLite {
  id: string;
  name: string;
  email: string | null;
  contact_id: string | null;
  status: string;
  source: string;
  created_at: string | Date;
}

const seatOf = (dataId: string, id: string) => queryOne<SeatLite>(`SELECT id, name, email, contact_id, status, source, created_at FROM class_bookings WHERE user_id = $1 AND id = $2`, [dataId, id]);

/** False until the database has the table: classes then book exactly as before. */
const ready = () => tableExists("class_payments");

async function paymentById(dataId: string, id: string): Promise<PayRow | null> {
  if (!(await ready())) return null;
  return queryOne<PayRow>(`SELECT ${COLS} FROM class_payments WHERE user_id = $1 AND id = $2`, [dataId, id]);
}

/** Move a payment from one state to another; false when someone else got there first. */
async function move(dataId: string, id: string, from: ClassPaymentStatus, to: ClassPaymentStatus): Promise<boolean> {
  const r = await withRetry(() => query(`UPDATE class_payments SET status = $4, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = $3 RETURNING id`, [id, dataId, from, to]));
  return r.length > 0;
}

/* ---------- what a class asks for ---------- */

export interface ClassPayPlan {
  terms: DepositTerms;
  refundable: boolean;
  cutoffHours: number;
  holdMinutes: number;
  currency: string;
  typeName: string;
  item: { unit_minor: number; tax_rate_bp: number; tax_rate_id?: string };
  /** The whole price with tax, and the part that keeps the place. */
  totalMinor: number;
  dueMinor: number;
}

async function payRule(dataId: string, typeId: string): Promise<{ terms: DepositTerms; refundable: boolean; cutoffHours: number; holdMinutes: number } | null> {
  const rule = (await tableExists("payment_rules")) ? await getRule(dataId, "booking_type", typeId) : null;
  if (rule) return rule.deposit_mode === "none" ? null : { terms: rule, refundable: rule.refundable, cutoffHours: rule.cutoff_hours, holdMinutes: rule.hold_minutes };
  // A deposit saved on the class type itself still counts, as it does for appointments.
  const legacy = await queryOne<{ deposit_minor: string | number | null }>(`SELECT deposit_minor FROM booking_types WHERE id = $1 AND user_id = $2`, [typeId, dataId]).catch(() => null);
  const amount = Number(legacy?.deposit_minor ?? 0);
  return amount > 0 ? { terms: { deposit_mode: "fixed", percent_bp: null, amount_minor: amount }, refundable: true, cutoffHours: 24, holdMinutes: 60 } : null;
}

/**
 * What booking one place online costs, or null when this class does not take online payment: no payment rule,
 * no price, nothing left after a member discount, or the business cannot take payments in that currency.
 */
export async function classPayPlan(dataId: string, typeId: string, discountBp = 0, contactId: string | null = null): Promise<ClassPayPlan | null> {
  if (!(await ready())) return null;
  const rule = await payRule(dataId, typeId);
  if (!rule) return null;
  const type = await getBookingType(dataId, typeId);
  const price = Number(type?.price_minor ?? 0);
  const unit = Math.round((price * (10_000 - Math.min(Math.max(discountBp, 0), 10_000))) / 10_000);
  if (!type || unit <= 0) return null;
  const currency = (type.currency ?? (await getWorkspaceCurrency(dataId))).toUpperCase();
  if (!(await canTakePayments(dataId, currency))) return null;
  const tax = await defaultLabourTax(dataId);
  const item = { unit_minor: unit, tax_rate_bp: tax.tax_rate_bp, ...(tax.tax_rate_id ? { tax_rate_id: tax.tax_rate_id } : {}) };
  const totals = await resolveDocumentTotals(dataId, [{ description: type.name, qty: 1, ...item }], { contactId });
  const due = depositAmount(rule.terms, totals.total_minor);
  if (due <= 0) return null;
  return { terms: rule.terms, refundable: rule.refundable, cutoffHours: rule.cutoffHours, holdMinutes: rule.holdMinutes, currency, typeName: type.name, item, totalMinor: totals.total_minor, dueMinor: due };
}

/* ---------- emails ---------- */

interface MailContext {
  session: SessionRow;
  timezone: string;
  typeName: string | null;
  i18n: I18nBundle;
  vars: { name: string; class: string; when: string };
}

async function mailContext(dataId: string, sessionId: string, seat: SeatLite): Promise<MailContext | null> {
  if (!seat.email) return null;
  const session = await getSession(dataId, sessionId);
  if (!session) return null;
  const type = await getBookingType(dataId, session.booking_type_id);
  const timezone = type ? await calendarTimezone(dataId, type) : "UTC";
  const i18n = await getRecipientI18n(dataId, { contactId: seat.contact_id, email: seat.email });
  return { session, timezone, typeName: type?.name ?? null, i18n, vars: { name: seat.name, class: type?.name ?? emailText("email.class.nameInline", i18n.locale), when: fmtWhen(session.starts_at, timezone, i18n) } };
}

const money = (minor: number, currency: string, i18n: I18nBundle) => formatMoney(minor, currency, i18n.tag);

function refundLine(t: { refundable: boolean; cutoffHours: number }, i18n: I18nBundle): string {
  if (!t.refundable) return emailText("email.depositRequest.notRefundable", i18n.locale);
  return t.cutoffHours > 0 ? emailText("email.depositRequest.refundableUntil", i18n.locale, { hours: t.cutoffHours }) : emailText("email.depositRequest.refundable", i18n.locale);
}

/** Queue one of the class payment emails. Never throws: the booking and the money stand without it. */
async function mail(dataId: string, seat: SeatLite, sessionId: string, kind: "classHold" | "classPaid" | "classReleased" | "classMoneyBack", vars: (c: MailContext) => Record<string, string | number> | Promise<Record<string, string | number>>): Promise<void> {
  try {
    const c = await mailContext(dataId, sessionId, seat);
    if (!c || !seat.email) return;
    const all = { ...c.vars, ...(await vars(c)) };
    await enqueueNotification(dataId, {
      channel: "email",
      recipient: seat.email,
      subject: emailText(`email.${kind}.subject` as EmailKey, c.i18n.locale, all),
      body: emailText(`email.${kind}.body` as EmailKey, c.i18n.locale, all),
      data: { classBookingId: seat.id, sessionId, kind: `class.${kind}`, locale: c.i18n.locale },
    });
  } catch (err) {
    console.error(`[class-payments] ${kind} email failed:`, err);
  }
}

/** A new cancel link for the seat (only the hash of the old one is kept). */
async function freshCancelUrl(dataId: string, seatId: string): Promise<string> {
  const token = newToken();
  await query(`UPDATE class_bookings SET cancel_token_hash = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, seatId, sha(token)]);
  return `${appOrigin()}/book/cancel/${token}?kind=class`;
}

/* ---------- booking ---------- */

export interface ClassPaymentStart {
  url: string;
  amountMinor: number;
  currency: string;
  expiresAt: string;
}

/**
 * The seat is taken: raise its invoice, hold it, and give the customer the way to pay. Throws when that cannot
 * be done, and leaves no invoice behind (the caller gives the seat back).
 */
export async function holdSeatForPayment(dataId: string, session: SessionRow, seatId: string, plan: ClassPayPlan, cancelToken: string, now = new Date()): Promise<ClassPaymentStart> {
  const seat = await seatOf(dataId, seatId);
  if (!seat) throw new Error("seat not found");
  const invoice = await createInvoice(dataId, {
    contact_id: seat.contact_id,
    currency: plan.currency,
    items: [{ description: `${plan.typeName}, ${new Date(session.starts_at).toISOString().slice(0, 10)}`.slice(0, 500), qty: 1, ...plan.item }],
    due_at: new Date(session.starts_at).toISOString(),
    notes: "Class booking",
  });
  const due = depositAmount(plan.terms, invoice.total_minor);
  const expires = holdExpiry(now, new Date(session.starts_at), plan.holdMinutes);
  let link: { url: string };
  try {
    await query(
      `INSERT INTO class_payments (id, user_id, session_id, invoice_id, due_minor, currency, refundable, cutoff_hours, status, hold_expires_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'awaiting', $9, NOW(), NOW())`,
      [seatId, dataId, session.id, invoice.id, due, invoice.currency, plan.refundable, plan.cutoffHours, expires.toISOString()]
    );
    link = await createPayLink(dataId, invoice.id, due < invoice.total_minor ? { amountMinor: due } : {});
  } catch (err) {
    await move(dataId, seatId, "awaiting", "cancelled").catch(() => false);
    await voidUnpaid(dataId, invoice.id).catch(() => false);
    throw err;
  }
  await mail(dataId, seat, session.id, "classHold", (c) => ({
    amount: money(due, invoice.currency, c.i18n),
    until: fmtWhen(expires, c.timezone, c.i18n),
    url: link.url,
    refundLine: refundLine(plan, c.i18n),
    cancelUrl: `${appOrigin()}/book/cancel/${cancelToken}?kind=class`,
  }));
  return { url: link.url, amountMinor: due, currency: invoice.currency, expiresAt: expires.toISOString() };
}

/** A new pay link for a place that is still waiting for its money, or null. */
export async function paymentLinkForSeat(dataId: string, seatId: string): Promise<ClassPaymentStart | null> {
  const p = await paymentById(dataId, seatId);
  if (!p || p.status !== "awaiting") return null;
  const invoice = await getInvoice(dataId, p.invoice_id);
  if (!invoice || invoice.status === "void" || invoice.status === "paid") return null;
  const due = Number(p.due_minor) - invoice.paid_minor;
  if (due <= 0) return null;
  const link = await createPayLink(dataId, invoice.id, due < invoice.outstanding_minor ? { amountMinor: due } : {});
  return { url: link.url, amountMinor: due, currency: invoice.currency, expiresAt: new Date(p.hold_expires_at ?? Date.now()).toISOString() };
}

/* ---------- money arriving ---------- */

/** Another place this person holds in the same class that needs no money any more. */
async function otherPlace(dataId: string, p: PayRow, seat: SeatLite): Promise<{ created_at: string | Date; id: string; paid: boolean } | null> {
  if (!seat.email) return null;
  const rows = await query<{ id: string; created_at: string | Date; status: string | null }>(
    `SELECT b.id, b.created_at, cp.status FROM class_bookings b LEFT JOIN class_payments cp ON cp.id = b.id AND cp.user_id = b.user_id
      WHERE b.user_id = $1 AND b.session_id = $2 AND LOWER(b.email) = $3 AND b.id <> $4 AND b.status IN ('booked', 'attended') LIMIT 20`,
    [dataId, p.session_id, seat.email.toLowerCase(), p.id]
  );
  const settled = rows.find((r) => r.status === null || r.status === "paid" || r.status === "kept");
  return settled ? { id: settled.id, created_at: settled.created_at, paid: settled.status !== null } : null;
}

/** Cancel a booked seat and free its place. */
async function dropSeat(dataId: string, seatId: string): Promise<string | null> {
  let sessionId: string | null = null;
  await withRetry(() =>
    transaction(async (c) => {
      sessionId = null;
      const r = await c.query<{ session_id: string }>(`UPDATE class_bookings SET status = 'cancelled', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'booked' RETURNING session_id`, [seatId, dataId]);
      if (!r.rows[0]) return;
      sessionId = r.rows[0].session_id;
      await c.query(`UPDATE class_sessions SET booked_count = GREATEST(booked_count - 1, 0), updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, sessionId]);
    })
  );
  return sessionId;
}

async function confirmPaid(dataId: string, p: PayRow): Promise<void> {
  if (!(await move(dataId, p.id, "awaiting", "paid"))) return;
  const seat = await seatOf(dataId, p.id);
  if (!seat || seat.status === "cancelled") return returnMoney(dataId, { ...p, status: "paid" }, null);
  const other = await otherPlace(dataId, p, seat);
  // Two places paid at the same moment: the one booked later is the one that goes back.
  const later = other && (!other.paid || new Date(other.created_at).getTime() < new Date(seat.created_at).getTime() || (new Date(other.created_at).getTime() === new Date(seat.created_at).getTime() && other.id < seat.id));
  if (later) {
    const sessionId = await dropSeat(dataId, p.id);
    await returnMoney(dataId, { ...p, status: "paid" }, "email.classMoneyBack.twice");
    if (sessionId) await promoteWaitlist(dataId, sessionId).catch(() => undefined);
    return;
  }
  const invoice = await getInvoice(dataId, p.invoice_id);
  const url = await freshCancelUrl(dataId, seat.id);
  await mail(dataId, seat, p.session_id, "classPaid", (c) => ({
    amount: money(invoice?.paid_minor ?? Number(p.due_minor), p.currency, c.i18n),
    restLine: invoice && invoice.outstanding_minor > 0 ? emailText("email.classPaid.rest", c.i18n.locale, { amount: money(invoice.outstanding_minor, p.currency, c.i18n) }) : "",
    refundLine: refundLine({ refundable: p.refundable, cutoffHours: Number(p.cutoff_hours) }, c.i18n),
    url,
  }));
}

/** The money came after the place was given back: take it again if there is room, otherwise send the money back. */
async function lateArrival(dataId: string, p: PayRow): Promise<void> {
  const seat = await seatOf(dataId, p.id);
  const twice = seat ? await otherPlace(dataId, p, seat) : null;
  let claimed = false;
  let took = false;
  if (seat && !twice) {
    await withRetry(() =>
      transaction(async (c) => {
        claimed = false;
        took = false;
        const r = await c.query(`UPDATE class_payments SET status = 'awaiting', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'released' RETURNING id`, [p.id, dataId]);
        if (!r.rowCount) return;
        claimed = true;
        const room = await c.query(
          `UPDATE class_sessions SET booked_count = booked_count + 1, updated_at = NOW()
            WHERE user_id = $1 AND id = $2 AND status = 'scheduled' AND starts_at > NOW()
              AND booked_count + (SELECT COUNT(*) FROM waitlist_entries w WHERE w.user_id = $1 AND w.session_id = $2 AND w.status = 'offered' AND w.offer_expires_at > NOW()) < capacity
          RETURNING id`,
          [dataId, p.session_id]
        );
        if (!room.rowCount) return;
        const back = await c.query(`UPDATE class_bookings SET status = 'booked', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'cancelled' RETURNING id`, [p.id, dataId]);
        if (back.rowCount) took = true;
        else await c.query(`UPDATE class_sessions SET booked_count = GREATEST(booked_count - 1, 0) WHERE user_id = $1 AND id = $2`, [dataId, p.session_id]);
      })
    );
    if (!claimed) return;
    if (took) return confirmPaid(dataId, { ...p, status: "awaiting" });
    return returnMoney(dataId, { ...p, status: "awaiting" }, "email.classMoneyBack.full");
  }
  return returnMoney(dataId, p, twice ? "email.classMoneyBack.twice" : null);
}

/** Send back everything paid for a place and close its invoice. `reason` is a line for the customer's email. */
async function returnMoney(dataId: string, p: PayRow, reason: EmailKey | null): Promise<void> {
  if (!(await move(dataId, p.id, p.status, "refunding"))) return;
  const invoice = await getInvoice(dataId, p.invoice_id);
  if (!invoice || invoice.paid_minor <= 0) {
    if (invoice) await voidUnpaid(dataId, invoice.id);
    await move(dataId, p.id, "refunding", "cancelled");
    return;
  }
  const paid = invoice.paid_minor;
  let back = 0;
  try {
    back = await refundInvoice(dataId, invoice.id, paid, `Class booking cancelled (invoice ${invoice.number})`);
    await creditDown(dataId, invoice.id, paid - back, invoice.items[0]?.tax_rate_bp ?? 0, `Class booking cancelled (invoice ${invoice.number})`);
  } catch (err) {
    console.error(`[class-payments] refund for invoice ${invoice.id} failed:`, err);
  }
  await move(dataId, p.id, "refunding", back >= paid ? "refunded" : "refund_failed");
  if (back < paid) await query(`INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`, [dataId, "A class payment could not be returned", `Invoice ${invoice.number}: refund it from the invoice.`]).catch(() => undefined);
  if (back <= 0) return;
  const seat = await seatOf(dataId, p.id);
  if (seat) await mail(dataId, seat, p.session_id, "classMoneyBack", (c) => ({ amount: money(back, p.currency, c.i18n), reasonLine: reason ? `${emailText(reason, c.i18n.locale)} ` : "" }));
}

/** Invoice hook: money arrived on an invoice. Confirms the place it pays for. Does nothing for other invoices. */
export async function onClassInvoiceMoney(dataId: string, invoiceId: string): Promise<void> {
  if (!(await ready())) return;
  const p = await queryOne<PayRow>(`SELECT ${COLS} FROM class_payments WHERE user_id = $1 AND invoice_id = $2 LIMIT 1`, [dataId, invoiceId]);
  if (!p || (p.status !== "awaiting" && p.status !== "released")) return;
  const invoice = await getInvoice(dataId, invoiceId);
  // Money on a closed invoice is held for the owner to decide (see payment holds).
  if (!invoice || invoice.status === "void" || invoice.paid_minor < Number(p.due_minor)) return;
  if (p.status === "released") await lateArrival(dataId, p);
  else await confirmPaid(dataId, p);
}

/** Can a place whose hold ran out still be paid for? Only while the class is still to come. */
export async function lapsedClassPaymentOpen(dataId: string, invoiceId: string): Promise<boolean> {
  if (!(await ready())) return false;
  return Boolean(
    await queryOne(
      `SELECT cp.id FROM class_payments cp JOIN class_sessions s ON s.id = cp.session_id AND s.user_id = cp.user_id
        WHERE cp.user_id = $1 AND cp.invoice_id = $2 AND cp.status = 'released' AND s.status = 'scheduled' AND s.starts_at > NOW() LIMIT 1`,
      [dataId, invoiceId]
    )
  );
}

/** A checkout paid after the hold ran out: open the invoice again so the payment can be recorded. */
export async function reopenLapsedClassPayment(dataId: string, invoiceId: string): Promise<boolean> {
  if (!(await lapsedClassPaymentOpen(dataId, invoiceId))) return false;
  return (await withRetry(() => query(`UPDATE invoices SET status = 'sent', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'void' RETURNING id`, [invoiceId, dataId]))).length > 0;
}

/* ---------- abandoned payments ---------- */

async function releaseOne(p: PayRow): Promise<boolean> {
  const dataId = p.user_id;
  const invoice: InvoiceDTO | null = await getInvoice(dataId, p.invoice_id);
  if (invoice && invoice.paid_minor >= Number(p.due_minor)) {
    await confirmPaid(dataId, p);
    return false;
  }
  if (await unsettledCharge(dataId, p.invoice_id)) return false;
  const seat = await seatOf(dataId, p.id);
  // They came, or the business took part of the money: the place stays and the rest is owed as usual.
  if (seat && (seat.status === "attended" || seat.status === "no_show")) {
    await move(dataId, p.id, "awaiting", "kept");
    return false;
  }
  if (invoice && invoice.paid_minor > 0) {
    await move(dataId, p.id, "awaiting", "paid");
    return false;
  }
  let claimed = false;
  let freed = false;
  await withRetry(() =>
    transaction(async (c) => {
      claimed = false;
      freed = false;
      const r = await c.query(`UPDATE class_payments SET status = 'released', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'awaiting' RETURNING id`, [p.id, dataId]);
      if (!r.rowCount) return;
      claimed = true;
      const b = await c.query(`UPDATE class_bookings SET status = 'cancelled', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'booked' RETURNING id`, [p.id, dataId]);
      if (!b.rowCount) return;
      freed = true;
      await c.query(`UPDATE class_sessions SET booked_count = GREATEST(booked_count - 1, 0), updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, p.session_id]);
    })
  );
  if (!claimed) return false;
  await voidUnpaid(dataId, p.invoice_id);
  if (freed && seat) {
    const slug = await orgSlugFor(dataId);
    await mail(dataId, seat, p.session_id, "classReleased", () => ({ url: `${appOrigin()}/book/${slug ?? "org"}/classes` }));
    await emitEvent(dataId, { type: "class.cancelled", entity: "class_booking", entityId: p.id, data: { sessionId: p.session_id, name: seat.name, reason: "Not paid in time", by: "system", creditReturned: false } });
    await promoteWaitlist(dataId, p.session_id).catch((err) => console.error("[class-payments] waitlist promotion failed:", err));
  }
  return true;
}

/** Cron hook: give back places whose payment never came. Bounded per tick; safe to run at the same time twice. */
export async function releaseUnpaidClassPlaces(now = new Date(), limit = 200): Promise<{ released: number }> {
  if (!(await ready())) return { released: 0 };
  const due = await query<PayRow>(`SELECT ${COLS} FROM class_payments WHERE status = 'awaiting' AND hold_expires_at <= $1 ORDER BY hold_expires_at ASC LIMIT $2`, [now.toISOString(), Math.min(Math.max(limit, 1), 1000)]);
  let released = 0;
  for (const p of due) {
    try {
      if (await releaseOne(p)) released += 1;
    } catch (err) {
      console.error(`[class-payments] release of ${p.id} failed:`, err instanceof Error ? err.message : err);
    }
  }
  return { released };
}

/* ---------- cancelling ---------- */

export interface SeatMoney {
  paid_minor: number;
  refunded: boolean;
  currency: string;
}

/**
 * The seat was cancelled: settle its money by the class's own rule. Unpaid places are simply closed.
 * `mayRefund` is the class's cancel decision (the same one that gives a prepaid session back).
 */
export async function settleCancelledSeat(dataId: string, seatId: string, o: { actor: CancelActor; mayRefund: boolean; startsAt: Date; now: Date }): Promise<SeatMoney | null> {
  const p = await paymentById(dataId, seatId);
  if (!p || (p.status !== "awaiting" && p.status !== "paid")) return null;
  const invoice = await getInvoice(dataId, p.invoice_id);
  const paid = invoice?.paid_minor ?? 0;
  if (!invoice || paid <= 0) {
    if (await move(dataId, p.id, p.status, "cancelled")) await voidUnpaid(dataId, p.invoice_id);
    return null;
  }
  const refunded = classMoneyBack({ actor: o.actor, mayRefund: o.mayRefund, refundable: p.refundable, cutoffHours: Number(p.cutoff_hours), startsAt: o.startsAt, now: o.now });
  if (refunded) await returnMoney(dataId, p, null);
  else if (await move(dataId, p.id, p.status, "kept")) {
    // What was paid stays with the business; the rest of the price is no longer owed.
    await creditDown(dataId, invoice.id, paid, invoice.items[0]?.tax_rate_bp ?? 0, `Class booking cancelled (invoice ${invoice.number})`);
  }
  return { paid_minor: paid, refunded, currency: p.currency };
}

/** What cancelling from the emailed link would do with the money. Null when nothing was paid. */
export async function classCancelPreview(token: string, now = new Date()): Promise<SeatMoney | null> {
  if (!token || token.length > 128 || !(await ready())) return null;
  const row = await queryOne<{ id: string; user_id: string; starts_at: string | Date }>(
    `SELECT b.id, b.user_id, s.starts_at FROM class_bookings b JOIN class_sessions s ON s.id = b.session_id AND s.user_id = b.user_id WHERE b.cancel_token_hash = $1 AND b.status = 'booked'`,
    [sha(token)]
  );
  if (!row) return null;
  const p = await paymentById(row.user_id, row.id);
  if (!p || (p.status !== "awaiting" && p.status !== "paid")) return null;
  const invoice = await getInvoice(row.user_id, p.invoice_id);
  if (!invoice || invoice.paid_minor <= 0) return null;
  const startsAt = new Date(row.starts_at);
  const refunded = classMoneyBack({ actor: "customer", mayRefund: startsAt.getTime() > now.getTime(), refundable: p.refundable, cutoffHours: Number(p.cutoff_hours), startsAt, now });
  return { paid_minor: invoice.paid_minor, refunded, currency: p.currency };
}

/* ---------- roster ---------- */

export interface RosterPayment {
  status: ClassPaymentStatus;
  due_minor: number;
  paid_minor: number;
  currency: string;
  invoice_id: string;
}

export async function paymentsForSession(dataId: string, sessionId: string): Promise<Map<string, RosterPayment>> {
  if (!(await ready())) return new Map();
  const rows = await query<{ id: string; status: ClassPaymentStatus; due_minor: string | number; currency: string; invoice_id: string; paid_minor: string | number | null }>(
    `SELECT cp.id, cp.status, cp.due_minor, cp.currency, cp.invoice_id, i.paid_minor FROM class_payments cp LEFT JOIN invoices i ON i.id = cp.invoice_id AND i.user_id = cp.user_id
      WHERE cp.user_id = $1 AND cp.session_id = $2 LIMIT 1000`,
    [dataId, sessionId]
  );
  return new Map(rows.map((r) => [r.id, { status: r.status, due_minor: Number(r.due_minor), paid_minor: Number(r.paid_minor ?? 0), currency: r.currency, invoice_id: r.invoice_id }]));
}
