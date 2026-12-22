import { query, queryOne } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";
import { PaymentTooLargeError, createInvoice, getInvoice, voidInvoice, type InvoiceDTO } from "@/lib/money/invoices";
import type { LineItem } from "@/lib/money/items";
import { defaultLabourTax } from "@/lib/money/job-invoice";
import { recordManualPayment, type ManualMethod } from "@/lib/money/manual-payments";
import { fmtMinorMoney } from "@/lib/money/minor";
import { getBooking, getBookingExtras, getBookingType, orgTimezone, upsertBookingContact, type BookingRow } from "./booking";

/**
 * Invoicing a finished appointment. Staff choose it (nothing is created on its own): the invoice is prefilled with the
 * customer, the service, its price and the workspace's tax setup, and is linked to the booking
 * (`bookings.invoice_id`, claimed with a conditional UPDATE) so one appointment is never billed twice.
 *
 * A held deposit is respected: if the deposit already drafted an invoice, that invoice is the one used; otherwise the
 * deposit is linked to the new invoice and comes off it when the invoice is sent or a payment is recorded.
 */

export class BookingInvoiceError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 400) {
    super(message);
    this.name = "BookingInvoiceError";
  }
}

export interface BookingInvoiceSummary {
  id: string;
  number: string;
  status: string;
  currency: string;
  total_minor: number;
  paid_minor: number;
  outstanding_minor: number;
  contact_email: string | null;
}

export interface BookingBilling {
  booking_id: string;
  service: string;
  price_minor: number | null;
  currency: string | null;
  /** Staff may raise an invoice now. */
  can_invoice: boolean;
  /** Why not (shown to staff). */
  blocked_reason: string | null;
  /** The live invoice for this appointment (never a void one). */
  invoice: BookingInvoiceSummary | null;
  /** Number of an earlier invoice that was voided: a new one may be raised. */
  voided_invoice_number: string | null;
  /** Deposit the customer paid for this appointment. */
  deposit: { held_minor: number; applied_minor: number; currency: string } | null;
  has_customer: boolean;
}

const summary = (i: InvoiceDTO): BookingInvoiceSummary => ({ id: i.id, number: i.number, status: i.status, currency: i.currency, total_minor: i.total_minor, paid_minor: i.paid_minor, outstanding_minor: i.outstanding_minor, contact_email: i.contact_email });

interface DepositLite {
  id: string;
  status: string;
  currency: string;
  invoice_id: string | null;
  remaining_minor: number;
  applied_minor: number;
}

async function bookingDeposits(dataId: string, bookingId: string): Promise<DepositLite[]> {
  if (!(await tableExists("deposits"))) return [];
  const rows = await query<{ id: string; status: string; currency: string; invoice_id: string | null; amount_minor: string | number; applied_minor: string | number; refunded_minor: string | number; forfeited_minor: string | number }>(
    `SELECT id, status, currency, invoice_id, amount_minor, applied_minor, refunded_minor, forfeited_minor FROM deposits
      WHERE user_id = $1 AND source_kind = 'booking' AND source_id = $2 AND status IN ('held', 'applying', 'applied') ORDER BY created_at ASC LIMIT 20`,
    [dataId, bookingId]
  );
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    currency: r.currency,
    invoice_id: r.invoice_id && !r.invoice_id.startsWith("claim:") ? r.invoice_id : null,
    remaining_minor: Number(r.amount_minor) - Number(r.applied_minor) - Number(r.refunded_minor) - Number(r.forfeited_minor),
    applied_minor: Number(r.applied_minor),
  }));
}

interface BookingJob {
  id: string;
  number: string;
  status: string;
  invoice_id: string | null;
}

/** The live field job made from this appointment (a cancelled one does not count). */
async function bookingJob(dataId: string, bookingId: string): Promise<BookingJob | null> {
  const rows = await query<BookingJob>(`SELECT id, number, status, invoice_id FROM service_jobs WHERE user_id = $1 AND booking_id = $2 AND status <> 'cancelled' ORDER BY created_at DESC LIMIT 1`, [dataId, bookingId]).catch(() => [] as BookingJob[]);
  return rows[0] ?? null;
}

/** Pure: can this appointment be invoiced now, and if not, why. */
export function invoiceBlock(status: string, price: number | null, hasLiveInvoice: boolean): string | null {
  if (hasLiveInvoice) return null;
  if (status === "cancelled") return "A cancelled appointment cannot be invoiced.";
  if (status === "no_show") return "This appointment was marked as a no-show, so it is not invoiced.";
  if (!price || price <= 0) return "This appointment has no price. Give its booking type a price, or invoice it from Billing.";
  return null;
}

async function liveInvoice(dataId: string, invoiceId: string | null): Promise<{ live: InvoiceDTO | null; voidNumber: string | null }> {
  if (!invoiceId) return { live: null, voidNumber: null };
  const inv = await getInvoice(dataId, invoiceId);
  if (!inv) return { live: null, voidNumber: null };
  return inv.status === "void" ? { live: null, voidNumber: inv.number } : { live: inv, voidNumber: null };
}

export async function getBookingBilling(dataId: string, bookingId: string): Promise<BookingBilling> {
  const b = await getBooking(dataId, bookingId);
  if (!b) throw new BookingInvoiceError("not_found", "Booking not found", 404);
  const type = b.booking_type_id ? await getBookingType(dataId, b.booking_type_id) : null;
  const extras = (await getBookingExtras(dataId, [b.id])).get(b.id);
  const deposits = await bookingDeposits(dataId, b.id);
  const first = await liveInvoice(dataId, extras?.invoice_id ?? null);
  let live = first.live;
  const voidNumber = first.voidNumber;
  // A deposit may have drafted the invoice before staff looked: that is this appointment's invoice.
  if (!live) {
    for (const d of deposits) {
      const found = await liveInvoice(dataId, d.invoice_id);
      if (found.live) {
        live = found.live;
        break;
      }
    }
  }
  // The field job made from this visit bills it: its invoice is this appointment's invoice, never a second one.
  const job = await bookingJob(dataId, b.id);
  if (!live && job?.invoice_id) live = (await liveInvoice(dataId, job.invoice_id)).live;
  const price = type?.price_minor == null ? null : Number(type.price_minor);
  const held = deposits.filter((d) => d.status === "held").reduce((n, d) => n + d.remaining_minor, 0);
  const applied = deposits.reduce((n, d) => n + d.applied_minor, 0);
  const block = invoiceBlock(b.status, price, Boolean(live));
  return {
    booking_id: b.id,
    service: type?.name ?? "Appointment",
    price_minor: price,
    currency: type?.currency ?? null,
    can_invoice: !block,
    blocked_reason: block,
    invoice: live ? summary(live) : null,
    voided_invoice_number: voidNumber,
    deposit: deposits.length > 0 ? { held_minor: held, applied_minor: applied, currency: deposits[0].currency } : null,
    has_customer: Boolean(b.contact_id || b.email || b.phone),
  };
}

/** Link an invoice to the appointment. Succeeds only while the booking still has no live invoice (or the voided one named). */
export async function linkBookingInvoice(dataId: string, bookingId: string, invoiceId: string, replacing: string | null): Promise<boolean> {
  try {
    const rows = await query<{ id: string }>(`UPDATE bookings SET invoice_id = $3 WHERE user_id = $1 AND id = $2 AND invoice_id IS NOT DISTINCT FROM $4::text RETURNING id`, [dataId, bookingId, invoiceId, replacing]);
    return rows.length > 0;
  } catch (err) {
    console.error("[booking-invoice] link failed:", err);
    return false;
  }
}

export interface BookingInvoiceResult {
  invoice: InvoiceDTO;
  /** True when this call raised a new invoice; false when it returned or linked one that already existed. */
  created: boolean;
  /** Plain-words remark for staff (deposit handling, missing customer). */
  note: string | null;
}

function whenLabel(b: Pick<BookingRow, "starts_at">, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(b.starts_at));
  } catch {
    return new Date(b.starts_at).toISOString().slice(0, 10);
  }
}

export interface AppointmentCharge {
  service: string;
  /** The booking type's currency (the price was quoted to the customer in it). */
  currency: string | null;
  line: LineItem;
}

/**
 * What the customer was told this appointment costs: the service and its price, with the workspace's default tax.
 * Null when the booking type has no price. Invoicing the appointment and invoicing the job made from it both charge
 * this line, so the figure never depends on which button staff pressed.
 */
export async function appointmentCharge(dataId: string, b: Pick<BookingRow, "starts_at" | "booking_type_id">): Promise<AppointmentCharge | null> {
  const type = b.booking_type_id ? await getBookingType(dataId, b.booking_type_id) : null;
  const price = type?.price_minor == null ? null : Number(type.price_minor);
  if (!type || !price || price <= 0) return null;
  const [tax, timezone] = await Promise.all([defaultLabourTax(dataId), orgTimezone(dataId)]);
  return {
    service: type.name,
    currency: type.currency ?? null,
    line: { description: `${type.name} on ${whenLabel(b, timezone)}`.slice(0, 500), qty: 1, unit_minor: price, tax_rate_bp: tax.tax_rate_bp, ...(tax.tax_rate_id ? { tax_rate_id: tax.tax_rate_id } : {}) },
  };
}

export async function invoiceBooking(dataId: string, bookingId: string): Promise<BookingInvoiceResult> {
  const b = await getBooking(dataId, bookingId);
  if (!b) throw new BookingInvoiceError("not_found", "Booking not found", 404);
  const extras = (await getBookingExtras(dataId, [b.id])).get(b.id);
  if (!extras) throw new BookingInvoiceError("not_ready", "Invoicing appointments needs a database update that has not been applied yet.", 503);

  const first = await liveInvoice(dataId, extras.invoice_id);
  if (first.live) return { invoice: first.live, created: false, note: null };
  const replacing = extras.invoice_id;

  const deposits = await bookingDeposits(dataId, b.id);
  // The deposit already drafted an invoice: use it, never a second one.
  for (const d of deposits) {
    const found = await liveInvoice(dataId, d.invoice_id);
    if (found.live) {
      if (await linkBookingInvoice(dataId, b.id, found.live.id, replacing)) {
        return { invoice: found.live, created: false, note: "This appointment already had an invoice from its deposit, so that invoice is used." };
      }
      const again = (await getBookingExtras(dataId, [b.id])).get(b.id);
      const won = await liveInvoice(dataId, again?.invoice_id ?? null);
      if (won.live) return { invoice: won.live, created: false, note: null };
      throw new BookingInvoiceError("conflict", "The appointment changed while the invoice was being raised. Refresh and try again.", 409);
    }
  }

  // The visit may already be billed from its field job: that invoice is this appointment's, never a second one.
  const job = await bookingJob(dataId, b.id);
  if (job?.invoice_id) {
    const found = await liveInvoice(dataId, job.invoice_id);
    if (found.live) return { invoice: found.live, created: false, note: `This appointment is billed on job ${job.number}, so that invoice is used.` };
  }

  const type = b.booking_type_id ? await getBookingType(dataId, b.booking_type_id) : null;
  const price = type?.price_minor == null ? null : Number(type.price_minor);
  const block = invoiceBlock(b.status, price, false);
  if (block) throw new BookingInvoiceError(b.status === "cancelled" || b.status === "no_show" ? "invalid_state" : "no_price", block, b.status === "cancelled" || b.status === "no_show" ? 409 : 422);

  // The customer comes with the appointment: one booked by hand with a phone or email gets its contact now.
  let contactId = b.contact_id;
  if (!contactId && (b.email || b.phone)) {
    const c = await upsertBookingContact(dataId, { name: b.name, email: b.email, phone: b.phone });
    if (c) {
      contactId = c.id;
      await query(`UPDATE bookings SET contact_id = $3 WHERE user_id = $1 AND id = $2 AND contact_id IS NULL`, [dataId, b.id, c.id]).catch(() => undefined);
    }
  }

  // The price is in the booking type's currency. A deposit taken in another currency cannot be credited against it,
  // and must never change what the figure means.
  const charge = await appointmentCharge(dataId, b);
  if (!charge) throw new BookingInvoiceError("no_price", "This appointment has no price. Give its booking type a price, or invoice it from Billing.", 422);
  const unlinked = deposits.filter((d) => d.status === "held" && !d.invoice_id);
  const currency = charge.currency ?? unlinked[0]?.currency;
  const held = unlinked.filter((d) => d.currency.toUpperCase() === currency?.toUpperCase());
  const invoice = await createInvoice(dataId, {
    contact_id: contactId,
    currency,
    items: [charge.line],
    notes: `${charge.service} with ${b.name}`.slice(0, 500),
  });

  if (!(await linkBookingInvoice(dataId, b.id, invoice.id, replacing))) {
    await voidInvoice(dataId, invoice.id).catch(() => undefined);
    const again = (await getBookingExtras(dataId, [b.id])).get(b.id);
    const won = await liveInvoice(dataId, again?.invoice_id ?? null);
    if (won.live) return { invoice: won.live, created: false, note: null };
    throw new BookingInvoiceError("conflict", "The appointment changed while the invoice was being raised. Refresh and try again.", 409);
  }
  // The deposit follows the invoice, so it can be credited and a second deposit invoice is never drafted.
  if (held.length > 0) {
    await query(`UPDATE deposits SET invoice_id = $3, updated_at = NOW() WHERE user_id = $1 AND source_kind = 'booking' AND source_id = $2 AND status = 'held' AND invoice_id IS NULL AND currency = $4`, [dataId, b.id, invoice.id, held[0].currency]).catch((err) => console.error("[booking-invoice] deposit link failed:", err));
  }
  const heldMinor = held.reduce((n, d) => n + d.remaining_minor, 0);
  const notes: string[] = [];
  if (heldMinor > 0) notes.push(`A deposit of ${fmtMinorMoney(heldMinor, held[0].currency)} is held for this appointment. It is credited when you send the invoice or record a payment.`);
  // A job not billed yet takes this invoice when it is (see `billJob`), so the visit is charged once.
  if (job) notes.push(`Job ${job.number} was made from this appointment and will use this invoice. Add any parts or extra labour to it in Billing.`);
  const other = unlinked.find((d) => !held.includes(d));
  if (other) notes.push(`A deposit of ${fmtMinorMoney(other.remaining_minor, other.currency)} is held in another currency, so it is not taken off this invoice. Refund it or settle it with the customer.`);
  if (!contactId) notes.push("This appointment has no customer record, so the invoice has none either. Add the customer in Billing before sending it.");
  return { invoice, created: true, note: notes.length > 0 ? notes.join(" ") : null };
}

export const PAYMENT_METHODS = ["cash", "card", "bank_transfer", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
/** The shared manual-payment methods: they decide which books account the money lands in (cash and bank, never the card gateway's clearing account). */
const MANUAL: Record<PaymentMethod, ManualMethod> = { cash: "cash", card: "card_machine", bank_transfer: "bank_transfer", other: "other" };

/**
 * Payment taken at the appointment (cash, card machine, bank transfer). Marks a draft invoice as sent, credits any held
 * deposit first, then records the payment for the amount still owed (or a smaller amount for a part payment). It goes
 * through the same manual-payment path as Billing, so the books, the balance check and the customer's receipt follow.
 */
export async function recordBookingPayment(dataId: string, bookingId: string, input: { method: PaymentMethod; amount_minor?: number | null }): Promise<{ invoice: InvoiceDTO; paid_minor: number; deposit_credited_minor: number }> {
  const billing = await getBookingBilling(dataId, bookingId);
  if (!billing.invoice) throw new BookingInvoiceError("no_invoice", "Raise the invoice for this appointment first.", 409);
  const invoiceId = billing.invoice.id;
  // Same link as the one shown: a booking whose invoice came from its deposit is linked now.
  const extras = (await getBookingExtras(dataId, [bookingId])).get(bookingId);
  if (extras && !extras.invoice_id) await linkBookingInvoice(dataId, bookingId, invoiceId, null);

  await query(
    `UPDATE invoices SET status = 'sent', sent_at = COALESCE(sent_at, NOW()),
            due_at = COALESCE(due_at, CASE WHEN terms_days IS NOT NULL THEN NOW() + make_interval(days => terms_days) END), updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status = 'draft'`,
    [invoiceId, dataId]
  );
  let credited = 0;
  try {
    const { applyDepositsToInvoice } = await import("@/lib/payment-plans/deposits");
    credited = await applyDepositsToInvoice(dataId, invoiceId);
  } catch (err) {
    console.error("[booking-invoice] applying the deposit failed:", err);
  }
  const fresh = await getInvoice(dataId, invoiceId);
  if (!fresh || fresh.status === "void") throw new BookingInvoiceError("no_invoice", "That invoice was voided. Raise a new one.", 409);
  const owed = fresh.outstanding_minor;
  if (owed <= 0) return { invoice: fresh, paid_minor: 0, deposit_credited_minor: credited };
  const amount = input.amount_minor ?? owed;
  if (!Number.isInteger(amount) || amount < 1) throw new BookingInvoiceError("invalid_amount", "Enter an amount greater than zero.");
  if (amount > owed) throw new BookingInvoiceError("invalid_amount", `That is more than the ${fmtMinorMoney(owed, fresh.currency)} still owed.`);
  try {
    // The key carries what was owed, so a double click records once and a second part payment is its own row.
    await recordManualPayment(dataId, invoiceId, { amount_minor: amount, method: MANUAL[input.method], idempotency_key: `appt-${bookingId}-${owed}-${amount}`.slice(0, 100) });
  } catch (err) {
    // Two people taking the last balance at once: the balance check inside the payment refuses the second.
    if (err instanceof PaymentTooLargeError) throw new BookingInvoiceError("invalid_amount", `That is more than the ${fmtMinorMoney(err.outstanding_minor, fresh.currency)} still owed.`);
    if (err instanceof Error && /^That is more than the balance/.test(err.message)) throw new BookingInvoiceError("invalid_amount", err.message);
    throw err;
  }
  const after = (await getInvoice(dataId, invoiceId)) ?? fresh;
  return { invoice: after, paid_minor: amount, deposit_credited_minor: credited };
}

/**
 * A deposit held for the appointment follows the invoice that bills the visit (here, the field job's invoice), so it is
 * credited when that invoice is sent or paid. Only deposits in the invoice's currency with no invoice yet; never throws.
 * Returns the amount still held for it.
 */
export async function linkBookingDeposits(dataId: string, bookingId: string, invoiceId: string, currency: string): Promise<number> {
  try {
    const held = (await bookingDeposits(dataId, bookingId)).filter((d) => d.status === "held" && !d.invoice_id && d.currency.toUpperCase() === currency.toUpperCase());
    if (held.length === 0) return 0;
    await query(`UPDATE deposits SET invoice_id = $3, updated_at = NOW() WHERE user_id = $1 AND source_kind = 'booking' AND source_id = $2 AND status = 'held' AND invoice_id IS NULL AND currency = $4`, [dataId, bookingId, invoiceId, currency.toUpperCase()]);
    return held.reduce((n, d) => n + d.remaining_minor, 0);
  } catch (err) {
    console.error("[booking-invoice] deposit link failed:", err);
    return 0;
  }
}

/** After a deposit invoice is drafted when the appointment is marked done, tie it to the appointment. */
export async function linkDepositInvoice(dataId: string, bookingId: string, invoiceId: string): Promise<void> {
  const row = await queryOne<{ invoice_id: string | null }>(`SELECT invoice_id FROM bookings WHERE user_id = $1 AND id = $2`, [dataId, bookingId]).catch(() => null);
  if (row && !row.invoice_id) await linkBookingInvoice(dataId, bookingId, invoiceId, null);
}
