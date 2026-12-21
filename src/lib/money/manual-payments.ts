import { providerForMethod, paymentMoment, ManualPaymentSchema, type ManualPaymentInput } from "./manual-methods";
import { getInvoice, recordPayment, type InvoiceDTO, type InvoiceStatus } from "./invoices";
import { query, queryOne } from "@/lib/dsql";

/**
 * A payment taken outside the payment provider: cash, a bank transfer, a cheque, a card machine, UPI or anything
 * else. It goes through `recordPayment` like every other payment, so the status, the books and the customer's
 * receipt follow. Part payments are fine; more than what is owed is refused.
 */

export { MANUAL_METHODS, MANUAL_METHOD_LABELS, ManualPaymentSchema, paymentMoment, providerForMethod, type ManualMethod, type ManualPaymentInput } from "./manual-methods";

export interface ManualPaymentResult {
  invoice: InvoiceDTO;
  payment_id: string | null;
  status: InvoiceStatus | null;
  /** The same submission arrived again: nothing was recorded twice. */
  duplicate: boolean;
}

export async function recordManualPayment(dataId: string, invoiceId: string, raw: ManualPaymentInput): Promise<ManualPaymentResult> {
  const input = ManualPaymentSchema.parse(raw);
  const inv = await getInvoice(dataId, invoiceId);
  if (!inv) throw new Error("Invoice not found");
  if (input.idempotency_key) {
    // Pressed twice: the first press is the payment, the second only reports it.
    const same = await queryOne<{ id: string }>(`SELECT id FROM invoice_payments WHERE invoice_id = $1 AND provider_ref = $2 AND status = 'succeeded' LIMIT 1`, [inv.id, `manual:${input.idempotency_key}`]);
    if (same) return { invoice: inv, payment_id: same.id, status: inv.status, duplicate: true };
  }
  if (inv.status === "void") throw new Error("This invoice is void: no payment can be recorded on it");
  if (inv.status === "paid" || inv.outstanding_minor <= 0) throw new Error("Nothing is owed on this invoice");
  if (input.amount_minor > inv.outstanding_minor) {
    const { fmtMoney } = await import("./format");
    throw new Error(`That is more than the balance. At most ${fmtMoney(inv.outstanding_minor, inv.currency)} is owed on this invoice.`);
  }
  const paidAt = paymentMoment(input.paid_on);
  // A draft that is paid in person was sent in every way that matters: it stops being a draft, with no email.
  if (inv.status === "draft") {
    await query(
      `UPDATE invoices SET status = 'sent', sent_at = COALESCE(sent_at, NOW()),
              due_at = COALESCE(due_at, CASE WHEN terms_days IS NOT NULL THEN NOW() + make_interval(days => terms_days) END), updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND status = 'draft'`,
      [inv.id, dataId]
    );
  }
  const res = await recordPayment({
    invoiceId: inv.id,
    provider: providerForMethod(input.method),
    // The idempotency key is the payment's identity: the same submission twice is the same payment.
    providerRef: input.idempotency_key ? `manual:${input.idempotency_key}` : null,
    amountMinor: input.amount_minor,
    currency: inv.currency,
    method: input.method,
    reference: input.reference?.trim() || null,
    paidAt,
    withinBalance: true,
    receipt: input.send_receipt !== false,
  });
  const after = (await getInvoice(dataId, inv.id)) ?? inv;
  return { invoice: after, payment_id: res.paymentId ?? null, status: res.status, duplicate: res.duplicate };
}
