import { createHash } from "crypto";
import { isUndefinedColumn, query } from "@/lib/dsql";
import { parseItems, type LineItem } from "@/lib/money/items";
import { clientNetwork } from "@/lib/request-limits";
import { WorkLockedError, withWorkLock } from "@/lib/system/work-lock";
import { holdCutoff } from "./abandoned-orders";

/**
 * An order keeps its stock aside until it is paid or its hold time runs out. Without a cap one visitor could empty a
 * shop by checking out again and again without paying, so the unpaid orders of one visitor are limited. The visitor is
 * a hash of their network address (`orders.client_key`), never the address itself. The email is not used while the
 * visitor is known: anyone can type someone else's, and could block them that way.
 */

/** Unpaid orders one visitor may have waiting at once. */
export const MAX_UNPAID_ORDERS = 3;
/** Visitors whose address is unknown share one bucket, so that bucket is wider. */
export const MAX_UNPAID_ORDERS_UNKNOWN = 100;
const WAIT_MS = 10_000;

export function shopClientKey(dataId: string, ip: string): string {
  return createHash("sha256").update(`shop-checkout:${dataId}:${clientNetwork(ip)}`, "utf8").digest("hex");
}

export type CapRefusal = "too_many_unpaid" | "busy";

/**
 * Pure rule. Besides the number of orders, the units of one product held by unpaid orders together may not pass what
 * the shop allows in one cart; otherwise a few full carts would still take everything.
 */
export function overUnpaidCap(open: ReadonlyArray<{ items: readonly LineItem[] }>, next: readonly LineItem[], opts: { maxOrders: number; maxQty: number | null }): boolean {
  if (open.length >= opts.maxOrders) return true;
  if (opts.maxQty === null || open.length === 0) return false;
  const held = new Map<string, number>();
  for (const o of open) for (const l of o.items) if (l.product_id) held.set(l.product_id, (held.get(l.product_id) ?? 0) + l.qty);
  const max = opts.maxQty;
  return next.some((l) => {
    const already = l.product_id ? held.get(l.product_id) ?? 0 : 0;
    return already > 0 && already + l.qty > max;
  });
}

async function openOrders(dataId: string, column: "client_key" | "customer_email", value: string, since: string): Promise<Array<{ items: LineItem[] }>> {
  // Paid and cancelled orders have another status; one past its hold time is about to be cancelled.
  const rows = await query<{ items: string | null }>(`SELECT items FROM orders WHERE user_id = $1 AND ${column} = $2 AND status = 'pending_payment' AND channel IS NULL AND created_at >= $3 LIMIT 200`, [dataId, value, since]);
  return rows.map((r) => ({ items: parseItems(r.items) }));
}

/**
 * Check the caps, then run `create` (which writes the order), one checkout at a time per visitor, so orders sent
 * together cannot all pass. `refuse` makes the error the shopper sees. Without a known caller there is no cap.
 */
export async function withUnpaidCap<T extends { order: { id: string } }>(
  dataId: string,
  visitor: { ip?: string | null; email: string },
  next: readonly LineItem[],
  shop: { holdMinutes: number; maxQty: number },
  refuse: (why: CapRefusal) => Error,
  create: () => Promise<T>
): Promise<T> {
  const ip = visitor.ip;
  if (!ip) return create();
  const key = shopClientKey(dataId, ip);
  const known = ip !== "unknown";
  let inside = false;
  try {
    return await withWorkLock(
      `shop-checkout:${key}`,
      async () => {
        inside = true;
        const since = holdCutoff(Date.now(), shop.holdMinutes).toISOString();
        const open = await openOrders(dataId, "client_key", key, since).catch((err) => {
          // A database without the column yet: the email is all there is to go by.
          if (!isUndefinedColumn(err)) throw err;
          return openOrders(dataId, "customer_email", visitor.email.trim().toLowerCase(), since);
        });
        if (overUnpaidCap(open, next, known ? { maxOrders: MAX_UNPAID_ORDERS, maxQty: shop.maxQty } : { maxOrders: MAX_UNPAID_ORDERS_UNKNOWN, maxQty: null })) throw refuse("too_many_unpaid");
        const made = await create();
        await query(`UPDATE orders SET client_key = $3 WHERE id = $1 AND user_id = $2`, [made.order.id, dataId, key]).catch((err) => {
          if (!isUndefinedColumn(err)) throw err;
        });
        return made;
      },
      WAIT_MS
    );
  } catch (err) {
    if (!inside && err instanceof WorkLockedError) throw refuse("busy");
    throw err;
  }
}
