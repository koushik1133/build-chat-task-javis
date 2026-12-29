import { createHash, randomUUID } from "crypto";
import { query, queryOne, transaction, withRetry, isUndefinedColumn } from "@/lib/dsql";
import { nextDocNumber } from "@/lib/docs/numbering";
import { hashToken, issueShareToken } from "@/lib/share-tokens";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { emitEvent } from "@/lib/events/bus";
import { PaymentsNotSetUpError } from "@/lib/payments/errors";
import type { PaymentEvent } from "@/lib/payments/types";
import { creditedSql, outstandingOf, refundDueOf, refundedSql } from "./credits";
import { parseItems, type LineItem } from "./items";
import { emailDate, emailMoney, recipientI18n } from "./email-locale";
import { emailText, renderEmail } from "@/lib/i18n/email";
import { resolveDocumentTotals } from "./tax-rates";
import { assertNonNegativeTotal } from "./totals-guard";
import { saveComplianceMeta } from "./compliance-meta";
import { getBillingSettings } from "./settings";
import { parseBreakdown, type TaxBreakdownRow } from "./tax";
import { businessName, getQuote } from "./quotes";
import { consumeForInvoice } from "@/lib/inventory/stock";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { resolveCurrency } from "./workspace-currency";
import { fmtMoney } from "./format";
import { unpaidOnlineOrderSql } from "./dunning";
import { tableExists } from "@/lib/table-exists";

export { computeTotals } from "./items";
export type { LineItem } from "./items";
export type { TaxBreakdownRow } from "./tax";

export type InvoiceStatus = "draft" | "sent" | "partially_paid" | "paid" | "void" | "overdue";

export interface InvoiceRow {
  id: string;
  user_id: string;
  contact_id: string | null;
  quote_id: string | null;
  number: string;
  status: InvoiceStatus;
  currency: string;
  subtotal_minor: string | number;
  tax_minor: string | number;
  total_minor: string | number;
  paid_minor: string | number;
  /** Issued credit notes (joined in, not a column). */
  credited_minor?: string | number | null;
  /** Money handed back on its payments (joined in, not a column). */
  refunded_minor?: string | number | null;
  due_at: string | null;
  items: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
  paid_at: string | null;
  tax_breakdown?: string | null;
  terms_days?: number | string | null;
  reminder_count?: number | string | null;
  last_reminder_at?: string | null;
  schedule_id?: string | null;
}

export interface InvoiceDTO {
  id: string;
  contact_id: string | null;
  contact_name: string | null;
  contact_email: string | null;
  quote_id: string | null;
  number: string;
  status: InvoiceStatus;
  currency: string;
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  paid_minor: number;
  /** Issued credit notes on this invoice. Never money received. */
  credited_minor: number;
  /** Money already handed back to the customer on this invoice's payments. */
  refunded_minor: number;
  /** What is still to pay: total, less paid, less credited. */
  outstanding_minor: number;
  /** Paid beyond the credited total: owed back to the customer. */
  refund_due_minor: number;
  due_at: string | null;
  terms_days: number | null;
  reminder_count: number;
  last_reminder_at: string | null;
  schedule_id: string | null;
  items: LineItem[];
  /** Changes whenever the stored lines do. Sent back with an edit, so lines someone else added are never overwritten. */
  lines_version: string;
  tax_breakdown: TaxBreakdownRow[];
  notes: string | null;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
  paid_at: string | null;
}

export interface PaymentRow {
  id: string;
  invoice_id: string;
  provider: string;
  provider_ref: string | null;
  /** Workspace payment account that took it. */
  payment_account_id?: string | null;
  amount_minor: string | number;
  currency: string;
  status: string;
  created_at: string;
  refunded_minor?: string | number | null;
  refunded_at?: string | null;
  refund_ref?: string | null;
  /** How a payment taken outside the provider was made (cash, bank_transfer, cheque, card_machine, upi, other). */
  method?: string | null;
  /** What the person typed with it (cheque number, bank reference). */
  reference?: string | null;
  receipt_sent_at?: string | null;
}

type JoinedRow = InvoiceRow & { contact_name: string | null; contact_email: string | null };

const SELECT_JOINED = `
  SELECT i.*, ${creditedSql("i")} AS credited_minor, ${refundedSql("i")} AS refunded_minor, c.full_name AS contact_name, c.email AS contact_email
    FROM invoices i LEFT JOIN crm_contacts c ON c.id = i.contact_id`;

/** A short fingerprint of the stored lines. Payments, reminders and notes do not change it. */
function linesVersion(rawItems: string | null): string {
  return createHash("sha256").update(rawItems ?? "").digest("hex").slice(0, 16);
}

function toDTO(r: JoinedRow): InvoiceDTO {
  const money = { status: r.status, total_minor: Number(r.total_minor), paid_minor: Number(r.paid_minor), credited_minor: Number(r.credited_minor ?? 0) };
  return {
    id: r.id,
    contact_id: r.contact_id,
    contact_name: r.contact_name,
    contact_email: r.contact_email,
    quote_id: r.quote_id,
    number: r.number,
    status: r.status,
    currency: r.currency,
    subtotal_minor: Number(r.subtotal_minor),
    tax_minor: Number(r.tax_minor),
    total_minor: money.total_minor,
    paid_minor: money.paid_minor,
    credited_minor: money.credited_minor,
    refunded_minor: Number(r.refunded_minor ?? 0),
    outstanding_minor: outstandingOf(money),
    refund_due_minor: refundDueOf(money),
    due_at: r.due_at,
    terms_days: r.terms_days === null || r.terms_days === undefined ? null : Number(r.terms_days),
    reminder_count: Number(r.reminder_count ?? 0),
    last_reminder_at: r.last_reminder_at ?? null,
    schedule_id: r.schedule_id ?? null,
    items: parseItems(r.items),
    lines_version: linesVersion(r.items),
    tax_breakdown: parseBreakdown(r.tax_breakdown),
    notes: r.notes,
    created_at: r.created_at,
    updated_at: r.updated_at,
    sent_at: r.sent_at,
    paid_at: r.paid_at,
  };
}

export async function listInvoices(dataId: string, opts: { status?: string; limit?: number; cursor?: Cursor | null } = {}): Promise<InvoiceDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${SELECT_JOINED} WHERE i.user_id = $1`;
  if (opts.status) {
    params.push(opts.status);
    sql += ` AND i.status = $${params.length}`;
  }
  sql += keysetClause(opts.cursor, params, { alias: "i." });
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  sql += ` ORDER BY ${keysetOrder("i.")} LIMIT $${params.length}`;
  return (await query<JoinedRow>(sql, params)).map(toDTO);
}

export async function getInvoice(dataId: string, id: string): Promise<InvoiceDTO | null> {
  const row = await queryOne<JoinedRow>(`${SELECT_JOINED} WHERE i.id = $1 AND i.user_id = $2`, [id, dataId]);
  return row ? toDTO(row) : null;
}

export async function getInvoiceById(id: string): Promise<InvoiceDTO | null> {
  const row = await queryOne<JoinedRow>(`${SELECT_JOINED} WHERE i.id = $1`, [id]);
  return row ? toDTO(row) : null;
}

export async function listPayments(invoiceId: string): Promise<PaymentRow[]> {
  return query<PaymentRow>(
    `SELECT * FROM invoice_payments WHERE invoice_id = $1 ORDER BY created_at ASC, id ASC`,
    [invoiceId]
  );
}

export interface CreateInvoiceInput {
  contact_id?: string | null;
  quote_id?: string | null;
  currency?: string;
  items: LineItem[];
  due_at?: string | null;
  /** Payment terms in days; `due_at` is derived from the send date when not given explicitly. */
  terms_days?: number | null;
  notes?: string | null;
  /** Recurring schedule that produced this invoice. */
  schedule_id?: string | null;
  /** Ship-to / delivery address (drives place of supply and US nexus when a tax profile exists). */
  ship_to?: { country?: string | null; state?: string | null; postal_code?: string | null } | null;
  reverse_charge?: boolean;
}

export async function createInvoice(dataId: string, input: CreateInvoiceInput): Promise<InvoiceDTO> {
  if (input.contact_id) {
    const c = await queryOne(`SELECT id FROM crm_contacts WHERE id = $1 AND user_id = $2`, [input.contact_id, dataId]);
    if (!c) throw new Error("Contact not found");
  }
  if (input.quote_id) {
    const q = await queryOne(`SELECT id FROM quotes WHERE id = $1 AND user_id = $2`, [input.quote_id, dataId]);
    if (!q) throw new Error("Quote not found");
  }
  const id = randomUUID();
  const [settings, totals] = await Promise.all([getBillingSettings(dataId), resolveDocumentTotals(dataId, input.items, { contactId: input.contact_id ?? null, shipTo: input.ship_to ?? null, reverseCharge: input.reverse_charge })]);
  assertNonNegativeTotal(totals);
  const number = await nextDocNumber(dataId, "invoice", settings.invoice_prefix);
  const terms = input.terms_days ?? (input.due_at ? null : settings.default_terms_days);
  const currency = await resolveCurrency(dataId, input.currency);
  await query(
    `INSERT INTO invoices (id, user_id, contact_id, quote_id, number, status, currency, subtotal_minor, tax_minor, total_minor,
       paid_minor, due_at, items, notes, tax_breakdown, terms_days, reminder_count, schedule_id)
     VALUES ($1, $2, $3, $4, $5, 'draft', $6, $7, $8, $9, 0, $10, $11, $12, $13, $14, 0, $15)`,
    [
      id, dataId, input.contact_id ?? null, input.quote_id ?? null, number, currency,
      totals.subtotal_minor, totals.tax_minor, totals.total_minor,
      input.due_at ?? null, JSON.stringify(input.items), input.notes ?? null,
      JSON.stringify(totals.breakdown), terms, input.schedule_id ?? null,
    ]
  );
  await saveComplianceMeta("invoices", dataId, id, totals);
  const inv = await getInvoice(dataId, id);
  if (!inv) throw new Error("Invoice vanished after insert");
  void emitEvent(dataId, { type: "invoice.created", entity: "invoice", entityId: id, data: { number, total_minor: totals.total_minor, currency: inv.currency, contact_id: input.contact_id ?? null, quote_id: input.quote_id ?? null } });
  return inv;
}

/** Convert a quote into a draft invoice (idempotent: returns the existing one if already converted). */
export async function createInvoiceFromQuote(dataId: string, quoteId: string, opts: { due_days?: number } = {}): Promise<InvoiceDTO> {
  const existing = await queryOne<JoinedRow>(
    `${SELECT_JOINED} WHERE i.quote_id = $1 AND i.user_id = $2 AND i.status <> 'void' ORDER BY i.created_at DESC LIMIT 1`,
    [quoteId, dataId]
  );
  if (existing) return toDTO(existing);
  const q = await getQuote(dataId, quoteId);
  if (!q) throw new Error("Quote not found");
  if (q.items.length === 0) throw new Error("Quote has no line items");
  // Without explicit `due_days` the invoice carries the org's default payment terms and
  // `due_at` is derived from the send date (sendInvoice), like any other invoice.
  return createInvoice(dataId, {
    contact_id: q.contact_id,
    quote_id: q.id,
    currency: q.currency,
    items: q.items,
    due_at: opts.due_days !== undefined ? new Date(Date.now() + opts.due_days * 86_400_000).toISOString() : null,
    notes: q.notes,
  });
}

export interface UpdateInvoiceInput {
  contact_id?: string | null;
  currency?: string;
  items?: LineItem[];
  due_at?: string | null;
  terms_days?: number | null;
  notes?: string | null;
  /** `lines_version` of the invoice the new `items` were made from. When the lines have changed since, the edit is refused. */
  expected_lines_version?: string;
}

export async function updateInvoice(dataId: string, id: string, input: UpdateInvoiceInput): Promise<InvoiceDTO> {
  const row = await queryOne<JoinedRow & { place_of_supply?: string | null; reverse_charge?: boolean | null }>(`${SELECT_JOINED} WHERE i.id = $1 AND i.user_id = $2`, [id, dataId]);
  if (!row) throw new Error("Invoice not found");
  const inv = toDTO(row);
  if (inv.status === "void" || inv.status === "paid") throw new Error(`Invoice is ${inv.status} and cannot be edited`);
  // A customer from another workspace can never be attached by a made-up id.
  if (input.contact_id) {
    const c = await queryOne(`SELECT id FROM crm_contacts WHERE id = $1 AND user_id = $2`, [input.contact_id, dataId]);
    if (!c) throw new Error("Contact not found");
  }
  const currencyChange = input.currency !== undefined && input.currency.toUpperCase() !== inv.currency.toUpperCase();
  if (inv.credited_minor > 0 && (input.items || currencyChange)) throw new Error("Line items and currency cannot change after a credit note was issued");
  // What was paid is in the invoice's currency: it cannot change under it.
  if (currencyChange && (inv.paid_minor > 0 || inv.refunded_minor > 0)) throw new Error("The currency cannot change after a payment was recorded");

  const sets: string[] = ["updated_at = NOW()"];
  const params: unknown[] = [id, dataId];
  let complianceTotals: Awaited<ReturnType<typeof resolveDocumentTotals>> | null = null;
  const push = (col: string, v: unknown) => {
    params.push(v);
    sets.push(`${col} = $${params.length}`);
  };
  // What the invoice was worth when it was read: a payment that lands during the edit is seen by the guard below.
  let floor: number | null = null;
  if (input.contact_id !== undefined) push("contact_id", input.contact_id);
  if (input.currency !== undefined) push("currency", input.currency.toUpperCase());
  if (input.due_at !== undefined) push("due_at", input.due_at);
  if (input.terms_days !== undefined) push("terms_days", input.terms_days);
  if (input.notes !== undefined) push("notes", input.notes);
  if (input.items) {
    // First of all the checks on the lines: the others would describe a total made from lines that are out of date.
    if (input.expected_lines_version !== undefined && input.expected_lines_version !== inv.lines_version) {
      throw new Error("Someone else changed the lines of this invoice while you were editing. Reload it and check the lines before saving.");
    }
    // Keep the document's original regime inputs: reverse-charge and (for 2-letter US state / EU country) the place of supply.
    const pos = row.place_of_supply && /^[A-Z]{2}$/.test(row.place_of_supply) ? row.place_of_supply : null;
    const t = await resolveDocumentTotals(dataId, input.items, { contactId: input.contact_id !== undefined ? input.contact_id : inv.contact_id, shipTo: pos ? { state: pos, country: pos } : null, reverseCharge: row.reverse_charge === true });
    assertNonNegativeTotal(t);
    // An edit never takes the invoice below what the customer has already paid: that money would be owed back.
    if (inv.paid_minor > 0 && t.total_minor < inv.paid_minor) {
      throw new Error(`The new total (${fmtMoney(t.total_minor, inv.currency)}) is less than the ${fmtMoney(inv.paid_minor, inv.currency)} already paid. Refund the difference first, or leave the lines as they are.`);
    }
    complianceTotals = t;
    floor = t.total_minor;
    push("items", JSON.stringify(input.items));
    push("subtotal_minor", t.subtotal_minor);
    push("tax_minor", t.tax_minor);
    push("total_minor", t.total_minor);
    push("tax_breakdown", JSON.stringify(t.breakdown));
  }
  let guard = "";
  if (floor !== null) {
    // The same statement refuses when the lines changed since the read, or a payment recorded since is more than the new total.
    params.push(row.items);
    guard = ` AND items IS NOT DISTINCT FROM $${params.length}::text`;
    params.push(floor);
    guard += ` AND COALESCE(paid_minor, 0) <= $${params.length} AND status NOT IN ('void', 'paid')`;
  }
  const done = await query<{ id: string }>(`UPDATE invoices SET ${sets.join(", ")} WHERE id = $1 AND user_id = $2${guard} RETURNING id`, params);
  if (done.length === 0) throw new Error("This invoice changed while you were editing it (its lines were changed, or a payment came in). Reload it and try again.");
  if (complianceTotals) await saveComplianceMeta("invoices", dataId, id, complianceTotals);
  await recomputeInvoiceStatus(id);
  // Changed lines on a sent invoice move stock with them. Never undoes the edit.
  if (complianceTotals && inv.status !== "draft") {
    try {
      const { reconcileStockForEditedInvoice } = await import("@/lib/inventory/invoice-stock");
      await reconcileStockForEditedInvoice(dataId, id);
    } catch (err) {
      console.error(`[invoices] stock reconcile failed for ${id}:`, err);
    }
  }
  const out = await getInvoice(dataId, id);
  if (!out) throw new Error("Invoice not found");
  return out;
}

/** Derive status from paid and credited vs total and due date. Never touches draft/void. `paid` means nothing is left to pay. */
export function deriveStatus(inv: { status: InvoiceStatus; total_minor: number; paid_minor: number; credited_minor?: number; refunded_minor?: number; due_at: string | null }): InvoiceStatus {
  if (inv.status === "draft" || inv.status === "void") return inv.status;
  if (inv.total_minor > 0 && inv.paid_minor + (inv.credited_minor ?? 0) >= inv.total_minor) return "paid";
  if (inv.paid_minor > 0) return "partially_paid";
  // Everything paid went back to the customer: it reads as open, but never as late. Nobody is chased for money that
  // was just returned; the business credits it, or asks for it again on purpose.
  if ((inv.refunded_minor ?? 0) > 0) return "sent";
  if (inv.due_at && new Date(inv.due_at).getTime() < Date.now()) return "overdue";
  return "sent";
}

type StatusRow = { user_id: string; status: InvoiceStatus; total_minor: string; due_at: string | null; items: string | null; quote_id: string | null; paid_minor: string; paid_at: string | Date | null };

export async function recomputeInvoiceStatus(id: string): Promise<InvoiceStatus | null> {
  let out: { next: InvoiceStatus; row: StatusRow; paid: number } | null = null as { next: InvoiceStatus; row: StatusRow; paid: number } | null;
  // A shop order still inside its hold is not late: a declined card must not mark the shopper overdue.
  const inHold = (await tableExists("orders")) ? `, ${unpaidOnlineOrderSql("i")} AS in_hold` : "";
  await withRetry(() =>
    transaction(async (c) => {
      out = null;
      // The row first: a payment and a credit note that land together are both counted by whoever comes second.
      const row = (await c.query<StatusRow>(`UPDATE invoices SET updated_at = updated_at WHERE id = $1 RETURNING user_id, status, total_minor, due_at, items, quote_id, paid_minor, paid_at`, [id])).rows[0];
      if (!row) return;
      const sums = (
        await c.query<{ paid: string | null; credited: string | null; refunded: string | null; in_hold?: boolean }>(
          `SELECT (SELECT SUM(amount_minor - COALESCE(refunded_minor, 0)) FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded') AS paid, ${refundedSql("i")} AS refunded, ${creditedSql("i")} AS credited${inHold} FROM invoices i WHERE i.id = $1`,
          [id]
        )
      ).rows[0];
      const paid = Number(sums?.paid ?? 0);
      let next = deriveStatus({ status: row.status, total_minor: Number(row.total_minor), paid_minor: paid, credited_minor: Number(sums?.credited ?? 0), refunded_minor: Number(sums?.refunded ?? 0), due_at: row.due_at });
      if (next === "overdue" && sums?.in_hold) next = "sent";
      // `paid_at` is when money settled it: an invoice that was only credited has none.
      await c.query(
        `UPDATE invoices SET paid_minor = $2, status = $3, paid_at = CASE WHEN $4::boolean THEN COALESCE(paid_at, NOW()) ELSE paid_at END, updated_at = NOW() WHERE id = $1`,
        [id, paid, next, next === "paid" && paid > 0]
      );
      out = { next, row, paid };
    })
  );
  if (!out) return null;
  const { next, row, paid } = out;
  const before = Number(row.paid_minor ?? 0);
  if (paid !== before || (next === "paid" && row.status !== "paid")) {
    try {
      // Payment plans: tick off the instalments this payment covers (idempotent).
      const { reconcilePlan } = await import("@/lib/payment-plans/plans");
      await reconcilePlan(row.user_id, id);
    } catch (err) {
      console.error(`[invoices] payment plan hook failed for ${id}:`, err);
    }
  }
  if (paid > before) {
    try {
      // A class place is confirmed once its share is in, which may be less than the whole invoice.
      const { onClassInvoiceMoney } = await import("@/lib/scheduling/class-payments");
      await onClassInvoiceMoney(row.user_id, id);
    } catch (err) {
      console.error(`[invoices] class payment hook failed for ${id}:`, err);
    }
  }
  // What was sold goes out when the money is in. An invoice settled by credit alone brought none, and a credit that
  // settles one that was paid before (money back, then a credit note) must not hand the goods over again.
  const sold = paid > 0 && (paid >= Number(row.total_minor) || paid > before || !row.paid_at);
  if (next === "paid" && row.status !== "paid" && sold) {
    void emitEvent(row.user_id, { type: "invoice.paid", entity: "invoice", entityId: id, data: { total_minor: Number(row.total_minor), quote_id: row.quote_id } });
    // Stock lifecycle: goods leave the shelf once the invoice is paid. Idempotent
    // per invoice inside consumeForInvoice; a failure (insufficient stock, missing
    // table) must never undo or block the payment itself.
    try {
      // Event ticket orders (channel 'events'): mark paid, convert the hold, issue tickets.
      // Runs before the storefront hook so the shop confirmation email is skipped for them.
      const { onPaidForTicketing } = await import("@/lib/ticketing/checkout");
      await onPaidForTicketing(row.user_id, id);
    } catch (err) {
      console.error(`[invoices] ticketing paid hook failed for ${id}:`, err);
    }
    try {
      // Stays (confirm the held dates) and deposits of leases and hire bookings.
      const { onPaidForProperty } = await import("@/lib/property/paid");
      await onPaidForProperty(row.user_id, id);
    } catch (err) {
      console.error(`[invoices] property paid hook failed for ${id}:`, err);
    }
    try {
      // Storefront orders linked to this invoice: mark paid, consume against the order
      // reservation, send the confirmation. Dynamic import keeps orders → invoices acyclic.
      const { markOrderPaidForInvoice } = await import("@/lib/storefront/orders");
      await markOrderPaidForInvoice(row.user_id, id);
    } catch (err) {
      console.error(`[invoices] order paid hook failed for ${id}:`, err);
    }
    try {
      // Membership charges linked to this invoice: mark the charge paid, activate/renew the subscription.
      const { onInvoicePaid } = await import("@/lib/memberships/billing");
      await onInvoicePaid(row.user_id, id);
    } catch (err) {
      console.error(`[invoices] membership paid hook failed for ${id}:`, err);
    }
    try {
      // Table deposits: issue the store credit that holds the money (before the engagement hook) and confirm the reservation.
      const { onPaidForRestaurant } = await import("@/lib/restaurant/deposits");
      await onPaidForRestaurant(row.user_id, id);
    } catch (err) {
      console.error(`[invoices] restaurant paid hook failed for ${id}:`, err);
    }
    try {
      // Customer engagement: loyalty points, referral reward, gift-card issuance (all idempotent per invoice).
      const { onPaidForEngagement } = await import("@/lib/engagement/listeners");
      await onPaidForEngagement(row.user_id, id);
    } catch (err) {
      console.error(`[invoices] engagement hook failed for ${id}:`, err);
    }
    try {
      await consumeForInvoice(row.user_id, id, parseItems(row.items), { quoteId: row.quote_id });
    } catch (err) {
      console.error(`[invoices] stock consumption failed for ${id}:`, err);
    }
  }
  return next;
}

/** Deposits the customer paid for this job come off the invoice. Never blocks sending it. */
async function applyDeposits(dataId: string, id: string): Promise<number> {
  try {
    const { applyDepositsToInvoice } = await import("@/lib/payment-plans/deposits");
    return await applyDepositsToInvoice(dataId, id);
  } catch (err) {
    console.error(`[invoices] applying deposits to ${id} failed:`, err);
    return 0;
  }
}

export async function sendInvoice(
  dataId: string,
  id: string,
  opts: { to?: string | null; message?: string | null } = {}
): Promise<{ invoice: InvoiceDTO; url: string; path: string }> {
  const inv = await getInvoice(dataId, id);
  if (!inv) throw new Error("Invoice not found");
  if (inv.status === "void") throw new Error("Invoice is void");
  if (inv.items.length === 0) throw new Error("Add at least one line item before sending");
  const to = (opts.to ?? inv.contact_email ?? "").trim();
  if (!to) throw new Error("No recipient email: set one on the contact or pass `to`");

  const link = await issueShareToken(dataId, "invoice", id, 90, { recipient: to });
  const from = await businessName(dataId);
  // due_at = sent_at + terms_days when the invoice carries terms and no explicit due date yet.
  await query(
    `UPDATE invoices SET status = CASE WHEN status = 'draft' THEN 'sent' ELSE status END, sent_at = COALESCE(sent_at, NOW()),
            due_at = COALESCE(due_at, CASE WHEN terms_days IS NOT NULL THEN COALESCE(sent_at, NOW()) + make_interval(days => terms_days) END),
            updated_at = NOW()
      WHERE id = $1 AND user_id = $2`,
    [id, dataId]
  );
  await applyDeposits(dataId, id);
  await recomputeInvoiceStatus(id);
  // Goods sold on credit leave stock when the invoice is issued. Idempotent, and never blocks sending: a missed
  // call is picked up by the five-minute invoice stock sweep.
  try {
    const { issueStockForInvoice } = await import("@/lib/inventory/invoice-stock");
    await issueStockForInvoice(dataId, id);
  } catch (err) {
    console.error(`[invoices] stock issue failed for ${id}:`, err);
  }
  // Re-read after the UPDATE: on the first send `due_at` was just derived from the terms.
  const out = await getInvoice(dataId, id);
  const dueAt = out?.due_at ?? inv.due_at;
  const toContact = to.toLowerCase() === (inv.contact_email ?? "").trim().toLowerCase();
  const i18n = await recipientI18n(dataId, toContact ? { contactId: inv.contact_id } : { email: to });
  const mail = renderEmail("invoiceSent", i18n.locale, {
    message: opts.message?.trim() ? opts.message.trim() + "\n\n" : "",
    from,
    number: inv.number,
    // What is left to pay: deposits paid before it went out and credits are already off.
    amount: emailMoney(i18n, (out ?? inv).outstanding_minor, inv.currency),
    url: link.url,
    dueLine: dueAt ? emailText("email.invoiceSent.dueLine", i18n.locale, { date: emailDate(i18n, dueAt) }) : "",
  });
  await enqueueNotification(dataId, {
    channel: "email",
    recipient: to,
    subject: mail.subject,
    body: mail.body,
    data: { kind: "invoice", invoice_id: id, number: inv.number, url: link.url, locale: i18n.locale },
  });
  void emitEvent(dataId, { type: "invoice.sent", entity: "invoice", entityId: id, data: { number: inv.number, to, total_minor: inv.total_minor, currency: inv.currency } });
  return { invoice: out ?? inv, url: link.url, path: link.path };
}

export async function voidInvoice(dataId: string, id: string): Promise<InvoiceDTO> {
  const inv = await getInvoice(dataId, id);
  if (!inv) throw new Error("Invoice not found");
  if (inv.status === "paid") throw new Error("A paid invoice cannot be voided");
  await withRetry(() =>
    transaction(async (c) => {
      // Row first, so a credit note issued at the same moment is seen. Voiding takes the whole sale out of the books;
      // with a credit note on it part of the sale would be taken out twice.
      const row = (await c.query<{ status: string }>(`UPDATE invoices SET updated_at = updated_at WHERE id = $1 AND user_id = $2 RETURNING status`, [id, dataId])).rows[0];
      if (row?.status === "paid") throw new Error("A paid invoice cannot be voided");
      const credited = (await c.query<{ s: string }>(`SELECT ${creditedSql("i")} AS s FROM invoices i WHERE i.id = $1`, [id])).rows[0];
      if (row?.status !== "void" && Number(credited?.s ?? 0) > 0) throw new Error("This invoice has a credit note. Credit the rest instead of voiding it");
      await c.query(`UPDATE invoices SET status = 'void', updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId]);
    })
  );
  try {
    // Deposits applied here go back to the customer's account; a payment plan on it ends.
    const { returnDepositsFromInvoice } = await import("@/lib/payment-plans/deposits");
    await returnDepositsFromInvoice(dataId, id);
    const { reconcilePlan } = await import("@/lib/payment-plans/plans");
    await reconcilePlan(dataId, id);
  } catch (err) {
    console.error(`[invoices] void hooks failed for ${id}:`, err);
  }
  try {
    // Goods the invoice had taken off the shelf go back. Idempotent.
    const { returnStockForVoidedInvoice } = await import("@/lib/inventory/invoice-stock");
    await returnStockForVoidedInvoice(dataId, id);
  } catch (err) {
    console.error(`[invoices] stock return failed for ${id}:`, err);
  }
  const out = await getInvoice(dataId, id);
  return out ?? inv;
}

export interface PaymentRowInput {
  invoiceId: string; provider: string; providerRef: string | null;
  amountMinor: number; currency: string; status: string;
  /** Workspace payment account that took (or will take) it; null for anything not paid through one. */
  accountId?: string | null;
  /** How a payment taken outside the provider was made (cash, bank_transfer, cheque, card_machine, upi, other). */
  method?: string | null;
  /** What the person typed with it (cheque number, bank reference). */
  reference?: string | null;
  /** The day the money came in, when it is not now. */
  paidAt?: Date | null;
}

/** The INSERT for one payment row, with or without the columns that came later. */
function paymentInsert(id: string, p: PaymentRowInput, o: { refKey: boolean; extras: boolean }): { sql: string; params: unknown[] } {
  const cols = ["id", "invoice_id", "provider", "provider_ref"];
  const params: unknown[] = [id, p.invoiceId, p.provider, p.providerRef];
  const add = (col: string, v: unknown) => { cols.push(col); params.push(v); };
  if (o.refKey) add("ref_key", p.providerRef ?? id);
  add("amount_minor", p.amountMinor);
  add("currency", p.currency);
  add("status", p.status);
  if (p.accountId) add("payment_account_id", p.accountId);
  if (o.extras && p.method) add("method", p.method);
  if (o.extras && p.reference) add("reference", p.reference);
  if (p.paidAt) add("created_at", p.paidAt.toISOString());
  return { sql: `INSERT INTO invoice_payments (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})`, params };
}

/**
 * Insert one invoice_payments row and return its id. `ref_key` makes the (invoice, provider, ref) uniqueness total —
 * provider_ref when present, else the row id — because DSQL has no partial unique indexes.
 * Falls back to the older column lists when ref_key, or method and reference, have not been migrated yet.
 */
export async function insertPaymentRow(p: PaymentRowInput): Promise<string> {
  const id = randomUUID();
  const hasExtras = Boolean(p.method || p.reference);
  const attempts: Array<{ refKey: boolean; extras: boolean }> = [{ refKey: true, extras: hasExtras }];
  if (hasExtras) attempts.push({ refKey: true, extras: false });
  // Losing the account of a payment would send its refund elsewhere: that fallback is never taken with one.
  if (!p.accountId) attempts.push({ refKey: false, extras: false });
  let last: unknown = null;
  for (const o of attempts) {
    const { sql, params } = paymentInsert(id, p, o);
    try {
      await query(sql, params);
      return id;
    } catch (err) {
      if (!isUndefinedColumn(err)) throw err;
      last = err;
    }
  }
  throw last;
}

/** Too much for what is owed: the amount that can be taken is `outstanding_minor`. */
export class PaymentTooLargeError extends Error {
  readonly code = "payment_too_large";
  constructor(readonly outstanding_minor: number, currency: string) {
    super(`That is more than the balance. At most ${fmtMoney(outstanding_minor, currency)} is owed on this invoice.`);
    this.name = "PaymentTooLargeError";
  }
}

/**
 * Insert a payment only when it fits what is owed, in one transaction that holds the invoice row: two people
 * recording the rest of a balance at the same moment cannot both succeed.
 */
async function insertPaymentWithinBalance(p: PaymentRowInput): Promise<string> {
  const id = randomUUID();
  const hasExtras = Boolean(p.method || p.reference);
  const attempts = hasExtras ? [true, false] : [false];
  let last: unknown = null;
  for (const extras of attempts) {
    try {
      await withRetry(() =>
        transaction(async (c) => {
          const row = (await c.query<{ status: string; total_minor: string }>(`UPDATE invoices SET updated_at = updated_at WHERE id = $1 RETURNING status, total_minor`, [p.invoiceId])).rows[0];
          if (!row) throw new Error("Invoice not found");
          if (row.status === "void") throw new Error("Invoice is void");
          const sums = (
            await c.query<{ paid: string | null; credited: string | null }>(
              `SELECT (SELECT SUM(amount_minor - COALESCE(refunded_minor, 0)) FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded') AS paid, ${creditedSql("i")} AS credited FROM invoices i WHERE i.id = $1`,
              [p.invoiceId]
            )
          ).rows[0];
          const owed = Math.max(0, Number(row.total_minor) - Number(sums?.paid ?? 0) - Number(sums?.credited ?? 0));
          if (p.amountMinor > owed) throw new PaymentTooLargeError(owed, p.currency);
          const { sql, params } = paymentInsert(id, p, { refKey: true, extras });
          await c.query(sql, params);
        })
      );
      return id;
    } catch (err) {
      if (!isUndefinedColumn(err)) throw err;
      last = err;
    }
  }
  throw last;
}

/**
 * Record a payment against an invoice and recompute status. Idempotent on
 * (provider, provider_ref) for succeeded payments so replays cannot double-count.
 * A customer receipt follows a succeeded payment unless that route already sends its own (see ./receipts).
 */
export async function recordPayment(input: {
  invoiceId: string;
  provider: string;
  providerRef: string | null;
  amountMinor: number;
  currency: string;
  status?: "succeeded" | "failed";
  accountId?: string | null;
  method?: string | null;
  reference?: string | null;
  /** The day the money came in, when it is not now. */
  paidAt?: Date | null;
  /** Refuse an amount above what is still owed (payments typed in by people; online ones are held for a decision instead). */
  withinBalance?: boolean;
  /** `false`: this route sends its own confirmation, or the person chose not to send one. */
  receipt?: boolean;
}): Promise<{ status: InvoiceStatus | null; duplicate: boolean; paymentId?: string }> {
  const st = input.status ?? "succeeded";
  if (!Number.isInteger(input.amountMinor) || input.amountMinor < 0) throw new Error("amountMinor must be a non-negative integer");
  const inv = await getInvoiceById(input.invoiceId);
  if (!inv) throw new Error("Invoice not found");
  if (inv.status === "void") {
    if (input.provider !== "stripe" && input.provider !== "razorpay") throw new Error("Invoice is void");
    // Real money on a closed invoice is never dropped (and a provider never gets an error it would retry for days).
    if (st === "failed" || !input.providerRef) return { status: inv.status, duplicate: true };
    const { recordOnClosedInvoice } = await import("@/lib/payments/holds");
    const first = await recordOnClosedInvoice(inv.id, { provider: input.provider, providerRef: input.providerRef, amountMinor: input.amountMinor, currency: input.currency.toUpperCase(), accountId: input.accountId ?? null });
    return { status: inv.status, duplicate: !first };
  }
  if (st === "succeeded" && inv.currency.toUpperCase() !== input.currency.toUpperCase()) {
    throw new Error(`Currency mismatch: invoice ${inv.currency}, payment ${input.currency}`);
  }
  if (input.providerRef) {
    // One row per (invoice, provider, provider_ref) — enforced by uq_invoice_payments_ref_key.
    // A `pending` row written by createPayLink (or an earlier `failed` attempt) is promoted in
    // place; a provider object that already succeeded is never downgraded or double-counted.
    const existing = await queryOne<{ id: string; status: string }>(
      `SELECT id, status FROM invoice_payments WHERE invoice_id = $1 AND provider = $2 AND provider_ref = $3 ORDER BY created_at DESC LIMIT 1`,
      [input.invoiceId, input.provider, input.providerRef]
    );
    // A first delivery may have died between writing the payment and updating the invoice.
    if (existing?.status === "succeeded") return { status: st === "failed" || inv.status === "paid" ? inv.status : await recomputeInvoiceStatus(input.invoiceId), duplicate: true, paymentId: existing.id };
    if (existing) {
      const promoted = await query<{ id: string }>(
        `UPDATE invoice_payments SET status = $2, amount_minor = $3, currency = $4,
                created_at = CASE WHEN $2 = 'succeeded' THEN NOW() ELSE created_at END
          WHERE id = $1 AND status <> 'succeeded' RETURNING id`,
        [existing.id, st, input.amountMinor, input.currency.toUpperCase()]
      );
      // Lost a race with a concurrent success for the same provider object: nothing more to record.
      if (promoted.length === 0) return { status: inv.status, duplicate: true, paymentId: existing.id };
      const status = await recomputeInvoiceStatus(input.invoiceId);
      if (st === "succeeded") {
        await afterOnlinePayment(input.invoiceId, input.provider);
        if (input.receipt !== false) await receiptFor(existing.id);
      }
      return { status, duplicate: false, paymentId: existing.id };
    }
  }
  let paymentId: string;
  try {
    const row: PaymentRowInput = {
      invoiceId: input.invoiceId, provider: input.provider, providerRef: input.providerRef,
      amountMinor: input.amountMinor, currency: input.currency.toUpperCase(), status: st, accountId: input.accountId,
      method: input.method ?? null, reference: input.reference ?? null, paidAt: input.paidAt ?? null,
    };
    paymentId = input.withinBalance && st === "succeeded" ? await insertPaymentWithinBalance(row) : await insertPaymentRow(row);
  } catch (err) {
    // Concurrent first write for the same provider_ref won the unique index: treat as the duplicate it is.
    const code = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "";
    const cause = err && typeof err === "object" && "cause" in err ? (err as { cause?: { code?: unknown } }).cause : null;
    if (input.providerRef && (code === "23505" || String(cause?.code ?? "") === "23505")) return { status: inv.status, duplicate: true };
    // The same submission already took what was owed (a double click): that is the duplicate, not an overpayment.
    if (err instanceof PaymentTooLargeError && input.providerRef) {
      const same = await queryOne<{ id: string }>(`SELECT id FROM invoice_payments WHERE invoice_id = $1 AND provider = $2 AND provider_ref = $3 AND status = 'succeeded' LIMIT 1`, [input.invoiceId, input.provider, input.providerRef]);
      if (same) return { status: (await getInvoiceById(input.invoiceId))?.status ?? inv.status, duplicate: true, paymentId: same.id };
    }
    throw err;
  }
  const status = await recomputeInvoiceStatus(input.invoiceId);
  if (st === "succeeded") {
    await afterOnlinePayment(input.invoiceId, input.provider);
    if (input.receipt !== false) await receiptFor(paymentId);
  }
  return { status, duplicate: false, paymentId };
}

/** The customer's receipt for a payment just recorded. Never blocks or undoes the payment. */
async function receiptFor(paymentId: string): Promise<void> {
  try {
    const { sendPaymentReceipt } = await import("./receipts");
    await sendPaymentReceipt(paymentId);
  } catch (err) {
    console.error(`[invoices] receipt for payment ${paymentId} failed:`, err);
  }
}

/** Too much came in? Held for a decision. Never undoes or blocks the payment itself. */
async function afterOnlinePayment(invoiceId: string, provider: string): Promise<void> {
  if (provider !== "stripe" && provider !== "razorpay" && provider !== "simulated") return;
  try {
    const owner = await queryOne<{ user_id: string }>(`SELECT user_id FROM invoices WHERE id = $1`, [invoiceId]);
    if (!owner) return;
    const { checkOverpayment } = await import("@/lib/payments/holds");
    await checkOverpayment(owner.user_id, invoiceId);
  } catch (err) {
    console.error(`[invoices] overpayment check failed for ${invoiceId}:`, err);
  }
}

/**
 * Whose event it is. `{ dataId, accountId }`: a workspace's own account, only its own records. `{ legacy }`: the
 * platform's account, only checkouts opened there before workspaces had their own. Omitted: in process callers.
 */
export type PaymentEventScope = { dataId: string; accountId: string | null } | { legacy: true };

/**
 * A void invoice that a late payment reopens: an event, stay or table deposit hold that lapsed. The same three cases
 * `applyPaymentEvent` reopens. Any other void invoice (a cancelled shop order, one voided by hand) is closed.
 */
export async function lapsedHoldCanBePaid(dataId: string, invoiceId: string): Promise<boolean> {
  const holds = [
    { table: "orders", sql: `SELECT id FROM orders WHERE user_id = $1 AND invoice_id = $2 AND channel = 'events' AND status = 'cancelled' LIMIT 1` },
    { table: "prop_stays", sql: `SELECT id FROM prop_stays WHERE user_id = $1 AND invoice_id = $2 AND status IN ('expired', 'cancelled') LIMIT 1` },
    { table: "rest_reservations", sql: `SELECT id FROM rest_reservations WHERE user_id = $1 AND deposit_invoice_id = $2 AND status IN ('expired', 'cancelled') LIMIT 1` },
  ];
  for (const h of holds) {
    if ((await tableExists(h.table)) && (await queryOne(h.sql, [dataId, invoiceId]))) return true;
  }
  const { lapsedClassPaymentOpen } = await import("@/lib/scheduling/class-payments");
  return lapsedClassPaymentOpen(dataId, invoiceId);
}

/** Resolve the invoice for a provider event (metadata id first, then provider_ref), inside the scope of the event. */
export async function findInvoiceForEvent(provider: string, evt: PaymentEvent, scope?: PaymentEventScope): Promise<InvoiceDTO | null> {
  const own = scope && "dataId" in scope ? scope : null;
  const row = evt.providerRef
    ? await queryOne<{ invoice_id: string; payment_account_id: string | null }>(
        `SELECT p.invoice_id, p.payment_account_id FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id
          WHERE p.provider = $1 AND p.provider_ref = $2 AND ($3::text IS NULL OR i.user_id = $3) ORDER BY (p.payment_account_id IS NOT DISTINCT FROM $4::text) DESC, p.created_at DESC LIMIT 1`,
        [provider, evt.providerRef, own?.dataId ?? null, own?.accountId ?? null]
      )
    : null;
  if (scope) {
    const account = own?.accountId ?? null;
    // A checkout opened through another account is not this account's to settle.
    if (row && (row.payment_account_id ?? null) !== account) return null;
    // Platform account: the row and the signed metadata have to name the same invoice.
    if (!own) return row && evt.invoiceId === row.invoice_id ? getInvoiceById(row.invoice_id) : null;
    if (row) return getInvoiceById(row.invoice_id);
    if (!evt.invoiceId) return null;
    const inv = await queryOne<{ id: string }>(`SELECT id FROM invoices WHERE id = $1 AND user_id = $2`, [evt.invoiceId, own.dataId]);
    return inv ? getInvoiceById(inv.id) : null;
  }
  if (evt.invoiceId) {
    const inv = await getInvoiceById(evt.invoiceId);
    if (inv) return inv;
  }
  return row ? getInvoiceById(row.invoice_id) : null;
}

/**
 * Apply a verified provider event to its invoice. Returns the new status, or
 * null when the event did not map to an invoice (caller decides how to log).
 */
export async function applyPaymentEvent(provider: string, evt: PaymentEvent, scope?: PaymentEventScope): Promise<{ invoiceId: string; status: InvoiceStatus | null } | null> {
  const inv = await findInvoiceForEvent(provider, evt, scope);
  if (!inv) return null;
  if (evt.type === "payment.succeeded" && evt.currency && evt.currency !== inv.currency.toUpperCase()) {
    // Retrying cannot fix it: tell the team once instead of failing the delivery for ever.
    const owner = await queryOne<{ user_id: string }>(`SELECT user_id FROM invoices WHERE id = $1`, [inv.id]);
    const { notifyTeam } = await import("@/lib/payments/notify");
    if (owner) await notifyTeam(owner.user_id, `A payment for invoice ${inv.number} was in another currency`, `It was paid in ${evt.currency}, the invoice is in ${inv.currency}. Check it with your payment provider.`, { invoice_id: inv.id });
    return { invoiceId: inv.id, status: inv.status };
  }
  if (inv.status === "void" && evt.type === "payment.succeeded") {
    // Tickets paid after their reservation lapsed: the money is real, so record it (then fulfil or refund).
    const owner = await queryOne<{ user_id: string }>(`SELECT user_id FROM invoices WHERE id = $1`, [inv.id]);
    if (owner && !(await (await import("@/lib/property/paid")).reopenLapsedPropertyInvoice(owner.user_id, inv.id))) {
      const { reopenLapsedInvoice } = await import("@/lib/ticketing/checkout");
      if (!(await reopenLapsedInvoice(owner.user_id, inv.id))) {
        const { reopenLapsedDeposit } = await import("@/lib/restaurant/deposits");
        await reopenLapsedDeposit(owner.user_id, inv.id);
        const { reopenLapsedClassPayment } = await import("@/lib/scheduling/class-payments");
        await reopenLapsedClassPayment(owner.user_id, inv.id);
      }
    }
  }
  const res = await recordPayment({
    invoiceId: inv.id,
    provider,
    providerRef: evt.providerRef || null,
    amountMinor: evt.amountMinor,
    currency: evt.currency || inv.currency,
    status: evt.type === "payment.succeeded" ? "succeeded" : "failed",
    accountId: scope && "dataId" in scope ? scope.accountId : null,
  });
  // Also for a repeat: every step of it happens once, and the first delivery may have died before it.
  if (evt.type === "payment.succeeded") await afterCheckoutPaid(inv.id, provider, evt, scope);
  return { invoiceId: inv.id, status: res.status };
}

/** Remember the provider's payment behind the checkout, and mark it when a card charge on the invoice is still unsettled. */
async function afterCheckoutPaid(invoiceId: string, provider: string, evt: PaymentEvent, scope?: PaymentEventScope): Promise<void> {
  if (!evt.providerRef) return;
  const row = await queryOne<{ id: string; amount_minor: string; currency: string; user_id: string }>(
    `SELECT p.id, p.amount_minor, p.currency, i.user_id FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id WHERE p.invoice_id = $1 AND p.provider = $2 AND p.provider_ref = $3 AND p.status = 'succeeded' LIMIT 1`,
    [invoiceId, provider, evt.providerRef]
  );
  if (!row) return;
  if (scope && "dataId" in scope && scope.accountId && evt.paymentId) {
    const { rememberObject } = await import("@/lib/payments/objects");
    await rememberObject(scope.dataId, scope.accountId, evt.paymentId, { kind: "invoice", id: row.id });
  }
  try {
    const { holdWhileUnsettled } = await import("@/lib/payments/holds");
    await holdWhileUnsettled(row.user_id, invoiceId, row.id, Number(row.amount_minor), row.currency);
  } catch (err) {
    console.error(`[invoices] unsettled charge check failed for ${invoiceId}:`, err);
  }
}

/**
 * A payment link for what is left (or part of it). The link is our own /p/pay page, so it does not expire with a
 * provider's checkout and nothing is opened with the provider until the customer presses Pay. The simulated
 * provider is paid on that page; its reference is stored as a pending payment row.
 */
export interface PayLink { url: string; provider: string; token: string; providerRef: string | null }

export async function createPayLink(dataId: string, id: string, opts: { /** Collect part of the balance (an instalment). */ amountMinor?: number } = {}): Promise<PayLink> {
  let inv = await getInvoice(dataId, id);
  if (!inv) throw new Error("Invoice not found");
  if (inv.status !== "void" && inv.status !== "paid" && (await applyDeposits(dataId, id)) > 0) inv = (await getInvoice(dataId, id)) ?? inv;
  const outstanding = await payableAmount(dataId, inv, opts.amountMinor);
  const { capabilities } = await import("@/lib/payments/resolve");
  const cap = await capabilities(dataId, inv.currency);
  if (!cap.ready) throw new PaymentsNotSetUpError();
  if (!cap.checkout.supported) throw new Error(`Online payment is not available in ${inv.currency}`);
  const share = await issueShareToken(dataId, "pay", id, 30);
  const origin = share.url.slice(0, share.url.length - share.path.length);
  let providerRef: string | null = null;
  if (cap.simulated) {
    const { simulatedProvider } = await import("@/lib/payments/simulated");
    const checkout = await simulatedProvider.createCheckout({
      invoiceId: inv.id, amountMinor: outstanding, currency: inv.currency, description: `Invoice ${inv.number}`,
      successUrl: `${origin}/p/pay/${share.token}?outcome=success`, cancelUrl: `${origin}/p/pay/${share.token}?outcome=cancel`, token: share.token,
    });
    providerRef = checkout.providerRef;
    // Pending row: links provider_ref → invoice for the event lookup; excluded from paid sums (status 'pending').
    await insertPaymentRow({ invoiceId: inv.id, provider: "simulated", providerRef, amountMinor: outstanding, currency: inv.currency, status: "pending" });
  } else {
    await query(`INSERT INTO payment_links (token_hash, user_id, invoice_id, amount_minor) VALUES ($1, $2, $3, $4)`, [hashToken(share.token), dataId, inv.id, opts.amountMinor === undefined ? null : outstanding]);
  }
  if (inv.status === "draft") {
    await query(`UPDATE invoices SET status = 'sent', sent_at = COALESCE(sent_at, NOW()), updated_at = NOW() WHERE id = $1`, [inv.id]);
  }
  return { url: `${origin}${share.path}`, provider: cap.provider ?? "simulated", token: share.token, providerRef };
}

/** What may be collected now. Throws when nothing can: closed, settled, or an earlier charge is still being checked. */
async function payableAmount(dataId: string, inv: InvoiceDTO, part?: number): Promise<number> {
  if (inv.status === "void") throw new Error("Invoice is void");
  if (inv.status === "paid") throw new Error("Invoice is already paid");
  const balance = inv.outstanding_minor;
  if (balance <= 0) throw new Error("Nothing outstanding on this invoice");
  if (part !== undefined && (!Number.isInteger(part) || part <= 0)) throw new Error("The amount must be more than zero");
  const { unsettledCharge } = await import("@/lib/payments/charges");
  if (await unsettledCharge(dataId, inv.id)) throw new PaymentBeingCheckedError();
  return Math.min(balance, part ?? balance);
}

/** A card charge on this invoice has no known outcome yet: paying again could pay twice. */
export class PaymentBeingCheckedError extends Error {
  readonly code = "payment_being_checked";
  constructor() {
    super("An earlier payment for this invoice is still being checked. Try again later.");
    this.name = "PaymentBeingCheckedError";
  }
}

/** Amount of a payment link (an instalment's part, or the balance). */
export async function payLinkAmount(invoiceId: string, token: string, outstanding: number): Promise<number> {
  const row = await queryOne<{ amount_minor: string | null }>(`SELECT amount_minor FROM payment_links WHERE token_hash = $1 AND invoice_id = $2`, [hashToken(token), invoiceId]).catch(() => null);
  return row?.amount_minor ? Math.min(Number(row.amount_minor), outstanding) : outstanding;
}

/** The customer pressed Pay on a link: open the provider's checkout on the workspace's own account. */
export async function startLinkCheckout(dataId: string, invoiceId: string, token: string): Promise<{ url: string }> {
  const inv = await getInvoice(dataId, invoiceId);
  if (!inv) throw new Error("Invoice not found");
  const balance = inv.outstanding_minor;
  const amount = await payableAmount(dataId, inv, balance > 0 ? await payLinkAmount(inv.id, token, balance) : undefined);
  const { providerFor } = await import("@/lib/payments/resolve");
  const { provider, accountId } = await providerFor(dataId);
  if (!accountId) throw new PaymentsNotSetUpError();
  const { appOrigin, sharePath } = await import("@/lib/share-tokens");
  const back = `${appOrigin()}${sharePath("pay", token)}`;
  const failed = await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM invoice_payments WHERE invoice_id = $1 AND payment_account_id = $2 AND status = 'failed'`, [inv.id, accountId]);
  const attempt = Number(failed?.n ?? 0);
  // An unpaid shop order is cancelled when its hold runs out: the provider's page closes then too.
  const { orderCheckoutExpiry } = await import("@/lib/storefront/checkout-expiry");
  const expiry = provider.checkoutLifetime ? await orderCheckoutExpiry(dataId, { invoiceId: inv.id, token, amountMinor: amount, attempt, limits: provider.checkoutLifetime }) : null;
  const checkout = await provider
    .createCheckout({
      invoiceId: inv.id, amountMinor: amount, currency: inv.currency, description: `Invoice ${inv.number}`,
      successUrl: `${back}?outcome=success`, cancelUrl: `${back}?outcome=cancel`, token, attempt, ...(expiry ? { expiresAt: expiry.at } : {}),
    })
    .catch(async (err: unknown) => {
      await expiry?.forget();
      throw err;
    });
  // Pending row: the webhook finds the invoice (and only this account may settle it). A second click opens the same checkout.
  await insertPaymentRow({ invoiceId: inv.id, provider: provider.id, providerRef: checkout.providerRef, amountMinor: amount, currency: inv.currency, status: "pending", accountId }).catch((err: unknown) => {
    const code = (err as { code?: unknown }).code ?? (err as { cause?: { code?: unknown } }).cause?.code;
    if (code !== "23505") throw err;
  });
  return { url: checkout.url };
}
