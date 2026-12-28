/**
 * A ticket order that was cancelled or refunded in full from the shop screens: its seats go back on sale and its
 * tickets stop working at the door. Safe to run again.
 */
import { query, queryOne, withRetry } from "@/lib/dsql";
import { revokeShareTokens } from "@/lib/share-tokens";
import { releaseHold, releaseSeat } from "./holds";

export async function unwindTicketOrder(dataId: string, orderId: string): Promise<number> {
  const order = await queryOne<{ status: string; invoice_id: string | null; total_minor: string | number }>(`SELECT status, invoice_id, total_minor FROM orders WHERE id = $1 AND user_id = $2`, [orderId, dataId]);
  if (!order) return 0;
  // Seats held for an order that was never paid.
  const hold = await queryOne<{ id: string }>(`SELECT id FROM ticket_holds WHERE user_id = $1 AND order_id = $2 AND status = 'ordered'`, [dataId, orderId]);
  if (hold) await releaseHold(dataId, hold.id, "released", ["ordered"]);

  const gross = Number((await queryOne<{ g: string | null }>(`SELECT SUM(qty * unit_minor) AS g FROM ticket_order_lines WHERE user_id = $1 AND order_id = $2`, [dataId, orderId]))?.g ?? 0);
  const paidBack = order.status === "refunded" && Boolean(order.invoice_id);
  // Each ticket's share of what was paid back.
  const ratio = gross > 0 ? Number(order.total_minor) / gross : 0;
  const tickets = await withRetry(() =>
    query<{ id: string; event_id: string; ticket_type_id: string }>(
      `UPDATE event_tickets SET status = $3, refunded_minor = CASE WHEN $3 = 'refunded' THEN GREATEST(refunded_minor, ROUND(price_minor * $4::numeric)) ELSE refunded_minor END, updated_at = NOW()
        WHERE user_id = $1 AND order_id = $2 AND status IN ('valid', 'checked_in') RETURNING id, event_id, ticket_type_id`,
      [dataId, orderId, paidBack ? "refunded" : "void", ratio]
    )
  );
  for (const t of tickets) {
    await releaseSeat(dataId, t.event_id, t.ticket_type_id);
    await revokeShareTokens("ticket", t.id).catch(() => undefined);
  }
  return tickets.length;
}
