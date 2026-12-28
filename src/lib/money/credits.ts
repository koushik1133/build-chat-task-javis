/**
 * What is owed on an invoice, in one place.
 *
 *   outstanding = max(0, total - paid - credited)
 *
 * `paid` is net of refunds. `credited` is every issued credit note on the invoice, in its currency. A note whose
 * money already went back to the customer (status `refunded`) still counts: the refund lowered `paid` by the same
 * amount, so the two cancel out and the note lowers nothing twice. This is the sum the books and the statements use.
 * Drafts count for nothing, and neither does a note that names no invoice (it stays on the customer's account).
 *
 * Credits are never money received: anything that reports income reads `paid`, not `total - outstanding`.
 */

export interface OwedInput {
  total_minor: number;
  paid_minor: number;
  credited_minor?: number | null;
  status?: string;
}

/** What is still to pay. Nothing on a void invoice. */
export function outstandingOf(i: OwedInput): number {
  return i.status === "void" ? 0 : Math.max(0, i.total_minor - i.paid_minor - (i.credited_minor ?? 0));
}

/** What the customer has paid beyond the credited total: owed back to them, never a negative balance on the invoice. */
export function refundDueOf(i: OwedInput): number {
  return i.status === "void" || i.status === "draft" ? 0 : Math.max(0, i.paid_minor + (i.credited_minor ?? 0) - i.total_minor);
}

/**
 * Status to show people: an invoice settled by credit alone was not paid, and one whose money went back to the
 * customer without a credit note is refunded (it is not chased, see `isRefundedOpen`).
 */
export function shownStatus(i: { status: string; paid_minor: number; credited_minor?: number | null; refunded_minor?: number | null }): string {
  if (i.status === "paid" && i.paid_minor <= 0 && (i.credited_minor ?? 0) > 0) return "credited";
  if (isRefundedOpen(i)) return "refunded";
  return i.status;
}

/**
 * Everything paid went back to the customer and no credit note covers it, so the invoice reads as unpaid again.
 * Nobody asks that customer for the money by themselves: the business decides whether it is still owed (and can
 * send a reminder or a pay link) or credits it.
 */
export function isRefundedOpen(i: { status: string; paid_minor: number; credited_minor?: number | null; refunded_minor?: number | null }): boolean {
  return (i.refunded_minor ?? 0) > 0 && i.paid_minor <= 0 && (i.credited_minor ?? 0) <= 0 && ["sent", "overdue", "partially_paid"].includes(i.status);
}

/** SQL: issued credits on the invoice behind `alias` (a table or alias of `invoices`). */
export function creditedSql(alias = "invoices"): string {
  return `COALESCE((SELECT SUM(icn.total_minor) FROM credit_notes icn WHERE icn.invoice_id = ${alias}.id AND icn.user_id = ${alias}.user_id AND icn.status <> 'draft' AND icn.currency = ${alias}.currency), 0)`;
}

/** SQL: money handed back on the invoice behind `alias` (what its payments say was refunded). */
export function refundedSql(alias = "invoices"): string {
  return `COALESCE((SELECT SUM(COALESCE(rp.refunded_minor, 0)) FROM invoice_payments rp WHERE rp.invoice_id = ${alias}.id AND rp.status = 'succeeded'), 0)`;
}

/** SQL: true when a refund was made on the invoice behind `alias`. Used to keep refunded customers out of reminders. */
export function hasRefundSql(alias = "invoices"): string {
  return `EXISTS (SELECT 1 FROM invoice_payments rq WHERE rq.invoice_id = ${alias}.id AND rq.status = 'succeeded' AND COALESCE(rq.refunded_minor, 0) > 0)`;
}

/** SQL: what is still to pay on the invoice behind `alias`. */
export function outstandingSql(alias = "invoices"): string {
  return `(CASE WHEN ${alias}.status = 'void' THEN 0 ELSE GREATEST(0, ${alias}.total_minor - COALESCE(${alias}.paid_minor, 0) - ${creditedSql(alias)}) END)`;
}

export interface PaymentMoment {
  id: string;
  at: number;
  net_minor: number;
}

/**
 * How much of what came in is too much and has to be decided on: money that arrived after the invoice was covered.
 * A note written before a payment lowers what that payment could cover. A note written afterwards is a credit the
 * business gave on money it already had: that is paid back on the note, and is not a payment that crossed.
 * Without credits this is paid - total.
 */
export function crossedOverpayment(totalMinor: number, paidMinor: number, payments: readonly PaymentMoment[], credits: ReadonlyArray<{ at: number; amount_minor: number }>): number {
  if (credits.length === 0) return Math.max(0, paidMinor - totalMinor);
  let upTo = paidMinor;
  let extra = 0;
  for (const p of [...payments].sort((a, b) => b.at - a.at)) {
    const before = credits.reduce((s, c) => (c.at <= p.at ? s + c.amount_minor : s), 0);
    extra += Math.min(Math.max(0, upTo - (totalMinor - before)), Math.max(0, p.net_minor));
    upTo -= p.net_minor;
  }
  return extra;
}
