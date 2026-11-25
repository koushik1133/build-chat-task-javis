import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { resolveShareToken } from "@/lib/share-tokens";
import { getSettings, iso, parseList, RestaurantError } from "./db";
import { loadMenu, resolveLines, type ResolvedLine } from "./menu";
import { addResolved, openTab } from "./tabs";

/**
 * Ordering from the table's QR code. The guest sends item and option ids only;
 * the order is priced here and the price kept. With approval on, staff accept
 * it; with approval off it goes straight to the tab, but only when staff have
 * already seated the table, so an old photo of the code cannot open a tab.
 */

const PENDING_PER_TABLE = 4;

export const GuestOrderSchema = z
  .object({
    client_uuid: z.string().uuid(),
    guest_name: z.string().trim().max(60).optional(),
    note: z.string().trim().max(300).optional(),
    lines: z.array(z.object({ item_id: z.string().min(1).max(100), qty: z.number().int().min(1).max(20), option_ids: z.array(z.string().max(60)).max(40).optional(), note: z.string().trim().max(200).optional() }).strict()).min(1).max(30),
  })
  .strict();

export interface GuestTable {
  dataId: string;
  tableId: string;
  name: string;
}

export async function resolveTableToken(dataId: string, token: string): Promise<GuestTable | null> {
  const share = await resolveShareToken("dine_table", token);
  if (!share || share.user_id !== dataId) return null;
  const t = await queryOne<{ id: string; name: string }>(`SELECT id, name FROM rest_tables WHERE id = $1 AND user_id = $2 AND active = TRUE`, [share.entity_id, dataId]);
  return t ? { dataId, tableId: t.id, name: t.name } : null;
}

export interface GuestOrderDTO {
  id: string;
  table_id: string;
  table_name: string | null;
  tab_id: string | null;
  status: "pending" | "accepting" | "accepted" | "rejected";
  guest_name: string | null;
  note: string | null;
  total_minor: number;
  currency: string;
  lines: Array<{ name: string; qty: number; options: string[]; note: string | null; total_minor: number }>;
  created_at: string;
}

interface Row { id: string; table_id: string; table_name?: string | null; tab_id: string | null; status: GuestOrderDTO["status"]; guest_name: string | null; note: string | null; lines: string; total_minor: string | number; currency: string; created_at: string | Date }
const COLS = "g.id, g.table_id, g.tab_id, g.status, g.guest_name, g.note, g.lines, g.total_minor, g.currency, g.created_at";

const toDTO = (r: Row): GuestOrderDTO => ({
  id: r.id, table_id: r.table_id, table_name: r.table_name ?? null, tab_id: r.tab_id, status: r.status, guest_name: r.guest_name, note: r.note, total_minor: Number(r.total_minor), currency: r.currency, created_at: iso(r.created_at) ?? "",
  lines: parseList<ResolvedLine>(r.lines).map((l) => ({ name: l.name, qty: l.qty, options: l.priced.modifiers.map((m) => m.name), note: l.note, total_minor: l.qty * l.priced.total_minor })),
});

export async function listGuestOrders(dataId: string, status: "pending" | null = "pending"): Promise<GuestOrderDTO[]> {
  const rows = await query<Row>(`SELECT ${COLS}, t.name AS table_name FROM rest_guest_orders g LEFT JOIN rest_tables t ON t.id = g.table_id AND t.user_id = g.user_id WHERE g.user_id = $1${status ? ` AND g.status IN ('pending', 'accepting')` : ""} ORDER BY g.created_at ASC LIMIT 100`, [dataId]);
  return rows.map(toDTO);
}

/** A guest sees the orders their own phone placed (by uuid), never anyone else's. */
export async function guestOrderStatus(table: GuestTable, uuids: readonly string[]): Promise<Array<{ client_uuid: string; status: "pending" | "accepted" | "rejected"; total_minor: number; currency: string }>> {
  if (uuids.length === 0) return [];
  const rows = await query<{ client_uuid: string; status: GuestOrderDTO["status"]; total_minor: string | number; currency: string }>(`SELECT client_uuid, status, total_minor, currency FROM rest_guest_orders WHERE user_id = $1 AND table_id = $2 AND client_uuid = ANY($3::text[])`, [table.dataId, table.tableId, uuids.slice(0, 20)]);
  return rows.map((r) => ({ client_uuid: r.client_uuid, status: r.status === "accepting" ? "pending" : r.status, total_minor: Number(r.total_minor), currency: r.currency }));
}

export async function placeGuestOrder(table: GuestTable, input: z.infer<typeof GuestOrderSchema>): Promise<{ status: "pending" | "accepted" | "rejected"; total_minor: number; currency: string; duplicate: boolean }> {
  const { dataId, tableId } = table;
  const prior = (await guestOrderStatus(table, [input.client_uuid]))[0];
  if (prior) return { status: prior.status, total_minor: prior.total_minor, currency: prior.currency, duplicate: true };
  const settings = await getSettings(dataId);
  if (!settings.qr_ordering) throw new RestaurantError(409, "ordering_closed", "Ordering from the table is not available");
  const seated = await queryOne<{ tab_id: string | null }>(`SELECT tab_id FROM rest_tables WHERE id = $1 AND user_id = $2`, [tableId, dataId]);
  if (!settings.qr_approval && !seated?.tab_id) throw new RestaurantError(409, "not_seated", "Please ask a member of staff to open your table first");
  const waiting = await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM rest_guest_orders WHERE user_id = $1 AND table_id = $2 AND status IN ('pending', 'accepting')`, [dataId, tableId]);
  if (Number(waiting?.n ?? 0) >= PENDING_PER_TABLE) throw new RestaurantError(429, "too_many_pending", "Please wait until your earlier orders are confirmed");
  const menu = await loadMenu(dataId);
  const lines = resolveLines(menu, input.lines, { qr: true });
  const total = lines.reduce((s, l) => s + l.qty * l.priced.total_minor, 0);
  const id = randomUUID();
  const rows = await query<{ id: string }>(
    `INSERT INTO rest_guest_orders (id, user_id, table_id, status, guest_name, note, lines, total_minor, currency, client_uuid) VALUES ($1, $2, $3, 'pending', $4, $5, $6, $7, $8, $9) ON CONFLICT (user_id, client_uuid) DO NOTHING RETURNING id`,
    [id, dataId, tableId, input.guest_name || null, input.note || null, JSON.stringify(lines), total, menu.ctx.currency, input.client_uuid]
  );
  if (rows.length === 0) {
    const again = (await guestOrderStatus(table, [input.client_uuid]))[0];
    // The uuid belongs to another table of this workspace: nothing about that order is revealed.
    if (!again) throw new RestaurantError(409, "duplicate", "Please send the order again");
    return { status: again.status, total_minor: again.total_minor, currency: again.currency, duplicate: true };
  }
  void emitEvent(dataId, { type: "restaurant.guest_order_placed", entity: "rest_guest_order", entityId: id, data: { table: table.name, total_minor: total, currency: menu.ctx.currency, lines: lines.length, approval: settings.qr_approval } });
  if (!settings.qr_approval) {
    const done = await acceptGuestOrder(dataId, id, null).then(() => true).catch(() => false);
    return { status: done ? "accepted" : "pending", total_minor: total, currency: menu.ctx.currency, duplicate: false };
  }
  return { status: "pending", total_minor: total, currency: menu.ctx.currency, duplicate: false };
}

/** Put a guest's order on the table's tab (opening one when the party sat down by itself) and send it. Safe to repeat: the tab lines are keyed by the order. */
export async function acceptGuestOrder(dataId: string, id: string, actorId: string | null): Promise<{ tab_id: string }> {
  const claimed = await withRetry(() =>
    query<Row>(`UPDATE rest_guest_orders g SET status = 'accepting', decided_by = $3, updated_at = NOW() WHERE g.id = $1 AND g.user_id = $2 AND (g.status = 'pending' OR (g.status = 'accepting' AND g.updated_at < $4)) RETURNING ${COLS}`, [id, dataId, actorId, new Date(Date.now() - 2 * 60_000).toISOString()])
  );
  const o = claimed[0];
  if (!o) {
    const cur = await queryOne<{ status: string; tab_id: string | null }>(`SELECT status, tab_id FROM rest_guest_orders WHERE id = $1 AND user_id = $2`, [id, dataId]);
    if (!cur) throw new RestaurantError(404, "not_found", "Order not found");
    if (cur.status === "accepted" && cur.tab_id) return { tab_id: cur.tab_id };
    throw new RestaurantError(409, "already_decided", cur.status === "accepting" ? "Someone else is accepting this order" : "This order was declined");
  }
  try {
    const seated = await queryOne<{ tab_id: string | null }>(`SELECT tab_id FROM rest_tables WHERE id = $1 AND user_id = $2`, [o.table_id, dataId]);
    const tabId = seated?.tab_id ?? (await openTab(dataId, actorId, { kind: "dine_in", table_ids: [o.table_id], covers: 1, client_uuid: id, force: true, ...(o.guest_name ? { customer_name: o.guest_name } : {}) })).id;
    const lines = parseList<ResolvedLine>(o.lines);
    if (o.note && lines[0]) lines[0] = { ...lines[0], note: [lines[0].note, o.note].filter(Boolean).join("; ") };
    await addResolved(dataId, actorId, tabId, lines, { client_uuid: id, fire: "first", source: "qr" });
    await query(`UPDATE rest_guest_orders SET status = 'accepted', tab_id = $3, decided_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'accepting'`, [id, dataId, tabId]);
    return { tab_id: tabId };
  } catch (err) {
    await query(`UPDATE rest_guest_orders SET status = 'pending', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'accepting'`, [id, dataId]).catch(() => undefined);
    throw err;
  }
}

export async function rejectGuestOrder(dataId: string, id: string, actorId: string | null): Promise<void> {
  const rows = await withRetry(() => query(`UPDATE rest_guest_orders SET status = 'rejected', decided_by = $3, decided_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'pending' RETURNING id`, [id, dataId, actorId]));
  if (rows.length === 0) throw new RestaurantError(409, "already_decided", "This order was already decided");
}
