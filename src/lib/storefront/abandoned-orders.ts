import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { tableExists } from "@/lib/table-exists";
import { finishUnpaidCancel, getOrder } from "./orders";
import { ORDER_HOLD, parseExtra } from "./settings";

/**
 * Abandoned online checkouts. A shopper who reaches payment and leaves would
 * otherwise hold stock, discounts and an invoice that is "due now" forever.
 * Each shop has a hold time (settings.order_hold_minutes, default one hour):
 * an order still waiting for payment after that is cancelled, its reservation
 * released, vouchers/points/gift card money returned and its invoice voided.
 *
 * Safe to run twice at once: every order is first CLAIMED by a conditional
 * `UPDATE ... WHERE status = 'pending_payment' ... RETURNING`, so only one
 * runner owns the clean-up. Paid orders never match the claim, and an order
 * with money in flight (a settled card payment, a charge with no known
 * outcome) is skipped and looked at again on the next tick. Only online shop
 * orders (no sales channel) are touched: event ticket orders keep their own
 * seat-hold expiry and till sales are never pending. Orders placed before this
 * sweep was switched on (`auto_expire` not set) are left alone: some were paid
 * outside the app and only a person can tell.
 */

export interface AbandonedOrdersResult {
  /** Orders cancelled by this run. */
  cancelled: number;
  /** Orders left alone because a payment may be on its way. */
  skipped: number;
}

/** Minutes an order has waited; pure so the cut-off is testable. */
export function holdCutoff(now: number, holdMinutes: number): Date {
  const mins = Number.isInteger(holdMinutes) && holdMinutes >= ORDER_HOLD.min ? holdMinutes : ORDER_HOLD.default;
  return new Date(now - mins * 60_000);
}

/** SQL: the invoice behind this order has real money on it (a gift card applied at checkout does not count). */
const MONEY_TAKEN_SQL = `EXISTS (SELECT 1 FROM invoice_payments pay WHERE pay.invoice_id = orders.invoice_id AND pay.status = 'succeeded' AND COALESCE(pay.provider, '') <> 'gift_card')`;

/**
 * True when real money (not a gift card applied at checkout) has been taken or is being checked for the invoice.
 * Fails closed: if either question cannot be answered, the order is left for the next tick rather than cancelled.
 */
async function paymentMayBeOnItsWay(dataId: string, invoiceId: string): Promise<boolean> {
  try {
    const paid = await queryOne<{ n: string | number }>(`SELECT COUNT(*) AS n FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded' AND COALESCE(provider, '') <> 'gift_card'`, [invoiceId]);
    if (Number(paid?.n ?? 0) > 0) return true;
    const { unsettledCharge } = await import("@/lib/payments/charges");
    return Boolean(await unsettledCharge(dataId, invoiceId));
  } catch (err) {
    console.error(`[abandoned-orders] could not check payments for invoice ${invoiceId}; leaving the order alone:`, err);
    return true;
  }
}

async function sweepOwner(dataId: string, limit: number, now: number): Promise<AbandonedOrdersResult> {
  const out: AbandonedOrdersResult = { cancelled: 0, skipped: 0 };
  const sf = await queryOne<{ settings: string | null }>(`SELECT settings FROM storefronts WHERE user_id = $1`, [dataId]).catch(() => null);
  const hold = parseExtra(sf?.settings).order_hold_minutes ?? ORDER_HOLD.default;
  const cutoff = holdCutoff(now, hold).toISOString();
  const rows = await query<{ id: string; invoice_id: string | null }>(
    `SELECT id, invoice_id FROM orders WHERE user_id = $1 AND auto_expire IS TRUE AND status = 'pending_payment' AND channel IS NULL AND created_at < $2 ORDER BY created_at ASC LIMIT $3`,
    [dataId, cutoff, limit]
  );
  for (const row of rows) {
    // An order whose invoice link was never written is still mid-checkout (or crashed there); give it the same hold, then clean it.
    if (row.invoice_id && (await paymentMayBeOnItsWay(dataId, row.invoice_id))) {
      out.skipped += 1;
      continue;
    }
    // The claim: only one runner gets the row back, and a paid order no longer matches. The payment check is repeated
    // inside the same statement, so money that landed after the check above (a webhook that has written the payment
    // but not yet flipped the order to paid) still stops the cancellation.
    const claimed = await withRetry(() =>
      query<{ id: string }>(
        `UPDATE orders SET status = 'cancelled', cancelled_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND auto_expire IS TRUE AND status = 'pending_payment' AND channel IS NULL AND created_at < $3 AND NOT ${MONEY_TAKEN_SQL} RETURNING id`,
        [row.id, dataId, cutoff]
      )
    );
    if (claimed.length === 0) continue;
    const order = await getOrder(dataId, row.id);
    if (!order) continue;
    let released = 0;
    try {
      released = await finishUnpaidCancel(dataId, order, "Abandoned checkout: not paid in time");
    } catch (err) {
      console.error(`[abandoned-orders] clean-up of ${order.number} failed:`, err);
    }
    // The payment arrived during the clean-up and the order went back to paid: nothing was cancelled.
    if ((await getOrder(dataId, row.id))?.status === "paid") {
      out.skipped += 1;
      continue;
    }
    out.cancelled += 1;
    void emitEvent(dataId, {
      type: "order.cancelled",
      entity: "order",
      entityId: order.id,
      data: { number: order.number, previous_status: "pending_payment", refunded_minor: 0, released, reason: "abandoned", customer_email: order.customer_email, contact_id: order.contact_id },
    });
  }
  return out;
}

/**
 * Cron hook: cancel every unpaid storefront order older than its shop's hold
 * time. Bounded per tick (`owners` shops, `perOwner` orders each).
 */
export async function sweepAbandonedOrders(opts: { owners?: number; perOwner?: number; now?: number } = {}): Promise<AbandonedOrdersResult> {
  const total: AbandonedOrdersResult = { cancelled: 0, skipped: 0 };
  if (!(await tableExists("orders"))) return total;
  const now = opts.now ?? Date.now();
  // The shortest hold any shop may choose; only shops with an order at least that old can have anything to cancel.
  const oldest = holdCutoff(now, ORDER_HOLD.min).toISOString();
  const owners = await query<{ user_id: string; oldest: string | Date }>(
    `SELECT user_id, MIN(created_at) AS oldest FROM orders WHERE auto_expire IS TRUE AND status = 'pending_payment' AND channel IS NULL AND created_at < $1 GROUP BY user_id ORDER BY oldest ASC LIMIT $2`,
    [oldest, Math.min(Math.max(opts.owners ?? 100, 1), 500)]
  );
  for (const o of owners) {
    try {
      const r = await sweepOwner(o.user_id, Math.min(Math.max(opts.perOwner ?? 50, 1), 200), now);
      total.cancelled += r.cancelled;
      total.skipped += r.skipped;
    } catch (err) {
      console.error(`[abandoned-orders] shop ${o.user_id} failed:`, err);
    }
  }
  return total;
}
