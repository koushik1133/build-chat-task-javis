import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { recordAudit } from "@/lib/audit";
import { nextDocNumber } from "@/lib/docs/numbering";
import { emitEvent } from "@/lib/events/bus";
import { PinError, requireManager, resolveStaffToken } from "@/lib/pos/pins";
import type { PosActor } from "@/lib/pos/sales";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { allOwned, getContext, inTx, iso, parseList, RestaurantError, type Tx } from "./db";
import { loadMenu, resolveLines, type ResolvedLine } from "./menu";
import { coursesToFire, FULFIL_STATUSES, lineTotal, MAX_COURSE, nextCourse, TAB_KINDS, turnMinutes, type ChosenModifier, type FulfilStatus, type TabItemStatus, type TabKind, type TabStatus } from "./pure";
import { claimTables, claimWhatIsFree, occupyTables, releaseClaims, reservedBetween, setTableStage, TableTakenError, vacateTables } from "./tables";

/**
 * Table tabs, takeaway and delivery orders. Every change to a tab's contents
 * first bumps `version` on the open tab inside its transaction, so two changes
 * to one tab serialise and nothing can be added to a tab that has closed.
 */

export interface TabItemDTO {
  id: string;
  item_id: string | null;
  product_id: string | null;
  name: string;
  qty: number;
  list_minor: number;
  unit_minor: number;
  total_minor: number;
  modifiers: ChosenModifier[];
  seat: number | null;
  course: number;
  station_id: string | null;
  status: TabItemStatus;
  ticket_id: string | null;
  bill_id: string | null;
  note: string | null;
  source: string;
  void_reason: string | null;
  fired_at: string | null;
}

export interface BillDTO {
  id: string;
  label: string;
  seat: number | null;
  parts: number;
  status: "open" | "paying" | "paid" | "void";
  sale_id: string | null;
  items_minor: number;
  total_minor: number;
  tip_minor: number;
  paid_at: string | null;
}

export interface TabDTO {
  id: string;
  number: string;
  kind: TabKind;
  status: TabStatus;
  table_ids: string[];
  covers: number;
  register_id: string | null;
  currency: string;
  contact_id: string | null;
  reservation_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  customer_address: string | null;
  promised_at: string | null;
  fulfil_status: FulfilStatus | null;
  note: string | null;
  opened_at: string;
  bill_at: string | null;
  closed_at: string | null;
  created_at: string;
  items_minor: number;
  unpaid_minor: number;
  items: TabItemDTO[];
  bills: BillDTO[];
}

interface TabRow {
  id: string; number: string; kind: TabKind; status: TabStatus; version: number; table_ids: string; covers: number; register_id: string | null; currency: string; contact_id: string | null; reservation_id: string | null; customer_name: string | null; customer_phone: string | null;
  customer_address: string | null; promised_at: string | Date | null; fulfil_status: FulfilStatus | null; note: string | null; opened_at: string | Date; bill_at: string | Date | null; closed_at: string | Date | null; created_at: string | Date;
}
const TAB_COLS = "id, number, kind, status, version, table_ids, covers, register_id, currency, contact_id, reservation_id, customer_name, customer_phone, customer_address, promised_at, fulfil_status, note, opened_at, bill_at, closed_at, created_at";

interface ItemRow {
  id: string; tab_id: string; item_id: string | null; product_id: string | null; name: string; qty: number; list_minor: string | number; unit_minor: string | number; modifiers: string; seat: number | null; course: number; station_id: string | null; status: TabItemStatus;
  ticket_id: string | null; bill_id: string | null; note: string | null; source: string; void_reason: string | null; fired_at: string | Date | null;
}
const ITEM_COLS = "id, tab_id, item_id, product_id, name, qty, list_minor, unit_minor, modifiers, seat, course, station_id, status, ticket_id, bill_id, note, source, void_reason, fired_at";

function toItem(r: ItemRow): TabItemDTO {
  const modifiers = parseList<ChosenModifier>(r.modifiers);
  const qty = Number(r.qty);
  const unit = Number(r.unit_minor);
  return {
    id: r.id, item_id: r.item_id, product_id: r.product_id, name: r.name, qty, list_minor: Number(r.list_minor), unit_minor: unit, total_minor: lineTotal({ qty, unit_minor: unit, modifiers }), modifiers, seat: r.seat === null ? null : Number(r.seat),
    course: Number(r.course), station_id: r.station_id, status: r.status, ticket_id: r.ticket_id, bill_id: r.bill_id, note: r.note, source: r.source, void_reason: r.void_reason, fired_at: iso(r.fired_at),
  };
}

interface BillRow { id: string; tab_id: string; label: string; seat: number | null; parts: number; status: BillDTO["status"]; sale_id: string | null; total_minor: string | number; tip_minor: string | number; paid_at: string | Date | null }
const BILL_COLS = "id, tab_id, label, seat, parts, status, sale_id, total_minor, tip_minor, paid_at";

function build(tabs: TabRow[], items: ItemRow[], bills: BillRow[]): TabDTO[] {
  return tabs.map((t) => {
    const own = items.filter((i) => i.tab_id === t.id).map(toItem);
    const live = own.filter((i) => i.status !== "void");
    const ownBills = bills.filter((b) => b.tab_id === t.id && b.status !== "void");
    const paid = new Set(ownBills.filter((b) => b.status === "paid").map((b) => b.id));
    return {
      id: t.id, number: t.number, kind: t.kind, status: t.status, table_ids: parseList(t.table_ids), covers: Number(t.covers), register_id: t.register_id, currency: t.currency, contact_id: t.contact_id, reservation_id: t.reservation_id, customer_name: t.customer_name,
      customer_phone: t.customer_phone, customer_address: t.customer_address, promised_at: iso(t.promised_at), fulfil_status: t.fulfil_status, note: t.note, opened_at: iso(t.opened_at) ?? "", bill_at: iso(t.bill_at), closed_at: iso(t.closed_at), created_at: iso(t.created_at) ?? "",
      items_minor: live.reduce((s, i) => s + i.total_minor, 0),
      unpaid_minor: live.filter((i) => !i.bill_id || !paid.has(i.bill_id)).reduce((s, i) => s + i.total_minor, 0),
      items: own,
      bills: ownBills.map((b) => ({ id: b.id, label: b.label, seat: b.seat === null ? null : Number(b.seat), parts: Number(b.parts), status: b.status, sale_id: b.sale_id, items_minor: live.filter((i) => i.bill_id === b.id).reduce((s, i) => s + i.total_minor, 0), total_minor: Number(b.total_minor), tip_minor: Number(b.tip_minor), paid_at: iso(b.paid_at) })),
    };
  });
}

async function hydrate(dataId: string, tabs: TabRow[]): Promise<TabDTO[]> {
  if (tabs.length === 0) return [];
  const ids = tabs.map((t) => t.id);
  const [items, bills] = await Promise.all([
    query<ItemRow>(`SELECT ${ITEM_COLS} FROM rest_tab_items WHERE user_id = $1 AND tab_id = ANY($2::text[]) ORDER BY course ASC, created_at ASC, id ASC LIMIT 5000`, [dataId, ids]),
    query<BillRow>(`SELECT ${BILL_COLS} FROM rest_bills WHERE user_id = $1 AND tab_id = ANY($2::text[]) ORDER BY created_at ASC, id ASC LIMIT 2000`, [dataId, ids]),
  ]);
  return build(tabs, items, bills);
}

export async function getTab(dataId: string, id: string): Promise<TabDTO | null> {
  const t = await queryOne<TabRow>(`SELECT ${TAB_COLS} FROM rest_tabs WHERE id = $1 AND user_id = $2`, [id, dataId]);
  return t ? (await hydrate(dataId, [t]))[0] : null;
}

export async function mustTab(dataId: string, id: string): Promise<TabDTO> {
  const t = await getTab(dataId, id);
  if (!t) throw new RestaurantError(404, "not_found", "Tab not found");
  return t;
}

export async function listTabs(dataId: string, opts: { status?: TabStatus | null; kind?: TabKind | null; limit?: number; cursor?: Cursor | null } = {}): Promise<TabDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `SELECT ${TAB_COLS} FROM rest_tabs WHERE user_id = $1`;
  if (opts.status) sql += ` AND status = $${params.push(opts.status)}`;
  if (opts.kind) sql += ` AND kind = $${params.push(opts.kind)}`;
  sql += keysetClause(opts.cursor, params);
  sql += ` ORDER BY ${keysetOrder()} LIMIT $${params.push(Math.min(Math.max(opts.limit ?? 100, 1), 300))}`;
  return hydrate(dataId, await query<TabRow>(sql, params));
}

/** Lock an open tab for a change. Throws when it has closed, merged or never existed. */
export async function touchTab(tx: Tx, dataId: string, tabId: string): Promise<TabRow> {
  const t = await tx.one<TabRow>(`UPDATE rest_tabs SET version = version + 1, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'open' RETURNING ${TAB_COLS}`, [tabId, dataId]);
  if (!t) throw new RestaurantError(409, "tab_closed", "This tab is no longer open");
  return t;
}

/** Hold tables for a tab. Without `force` a reservation in that time refuses it, also one booked at this very moment. */
async function hold(tx: Tx, dataId: string, tableIds: readonly string[], from: Date, to: Date, tabId: string, force: boolean): Promise<void> {
  if (force) return claimWhatIsFree(tx, dataId, tableIds, from, to, { kind: "tab", id: tabId });
  try {
    await claimTables(tx, dataId, tableIds, from, to, { kind: "tab", id: tabId });
  } catch (err) {
    if (err instanceof TableTakenError) throw new RestaurantError(409, "reserved_soon", "A reservation needs that table before this party would leave");
    throw err;
  }
}

/* ── open ────────────────────────────────────────────────────────────────── */

export const OpenTabSchema = z
  .object({
    kind: z.enum(TAB_KINDS),
    table_ids: z.array(z.string().min(1).max(100)).max(8).optional(),
    covers: z.number().int().min(1).max(200).optional(),
    reservation_id: z.string().max(100).optional(),
    waitlist_id: z.string().max(100).optional(),
    contact_id: z.string().max(100).nullable().optional(),
    customer_name: z.string().trim().max(200).nullable().optional(),
    customer_phone: z.string().trim().max(40).nullable().optional(),
    customer_address: z.string().trim().max(500).nullable().optional(),
    promised_at: z.string().datetime({ offset: true }).nullable().optional(),
    delivery_fee_minor: z.number().int().min(0).max(10_000_000).optional(),
    note: z.string().trim().max(600).nullable().optional(),
    client_uuid: z.string().uuid(),
    /** Seat the table even though a reservation needs it before the usual turn is over. */
    force: z.boolean().optional(),
  })
  .strict();
export type OpenTabInput = z.infer<typeof OpenTabSchema>;

export async function openTab(dataId: string, actorId: string | null, input: OpenTabInput, now: Date = new Date()): Promise<TabDTO> {
  const prior = await queryOne<TabRow>(`SELECT ${TAB_COLS} FROM rest_tabs WHERE user_id = $1 AND client_uuid = $2`, [dataId, input.client_uuid]);
  if (prior) return (await hydrate(dataId, [prior]))[0];
  const { settings, currency } = await getContext(dataId);
  const tableIds = input.kind === "dine_in" ? [...new Set(input.table_ids ?? [])].sort() : [];
  if (input.kind === "dine_in" && tableIds.length === 0) throw new RestaurantError(400, "table_required", "Choose a table");
  if (!(await allOwned(dataId, "rest_tables", tableIds))) throw new RestaurantError(400, "invalid_reference", "Table not found");
  if (input.contact_id && !(await allOwned(dataId, "crm_contacts", [input.contact_id]))) throw new RestaurantError(400, "invalid_contact", "Customer not found");
  if (input.kind !== "dine_in" && !input.customer_name) throw new RestaurantError(400, "name_required", "Add the customer's name");
  if (input.kind === "delivery" && !input.customer_address) throw new RestaurantError(400, "address_required", "Add the delivery address");
  const reservation = input.reservation_id ? await queryOne<{ id: string; party: number; contact_id: string | null; name: string; note: string | null }>(`SELECT id, party, contact_id, name, note FROM rest_reservations WHERE id = $1 AND user_id = $2`, [input.reservation_id, dataId]) : null;
  if (input.reservation_id && !reservation) throw new RestaurantError(404, "not_found", "Reservation not found");
  const waiting = input.waitlist_id ? await queryOne<{ id: string; party: number; name: string }>(`SELECT id, party, name FROM rest_waitlist WHERE id = $1 AND user_id = $2`, [input.waitlist_id, dataId]) : null;
  if (input.waitlist_id && !waiting) throw new RestaurantError(404, "not_found", "Waitlist entry not found");

  const id = randomUUID();
  const covers = input.covers ?? (reservation ? Number(reservation.party) : waiting ? Number(waiting.party) : 1);
  const number = await nextDocNumber(dataId, "rest_tab");
  const until = new Date(now.getTime() + turnMinutes(settings.turn_times, covers) * 60_000);
  try {
    await inTx(async (tx) => {
      if (tableIds.length > 0) {
        await occupyTables(tx, dataId, tableIds, id);
        const clash = input.force ? [] : await reservedBetween(tx, dataId, tableIds, now, until, reservation ? [reservation.id] : []);
        if (clash.length > 0) throw new RestaurantError(409, "reserved_soon", "A reservation needs this table before this party would leave", { reserved_at: new Date(Math.min(...clash.map((c) => c.bucket)) * 15 * 60_000).toISOString() });
      }
      await tx.rows(
        `INSERT INTO rest_tabs (id, user_id, number, kind, table_ids, covers, register_id, currency, contact_id, reservation_id, customer_name, customer_phone, customer_address, promised_at, delivery_fee_minor, fulfil_status, note, client_uuid, opened_by, opened_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
        [id, dataId, number, input.kind, JSON.stringify(tableIds), covers, settings.register_id, currency, input.contact_id ?? reservation?.contact_id ?? null, reservation?.id ?? null, input.customer_name ?? reservation?.name ?? waiting?.name ?? null, input.customer_phone ?? null, input.customer_address ?? null, input.promised_at ?? null, 0, input.kind === "dine_in" ? null : "new", input.note ?? reservation?.note ?? null, input.client_uuid, actorId, now.toISOString()]
      );
      if (reservation) {
        const r = await tx.one(`UPDATE rest_reservations SET status = 'seated', seated_at = $4, tab_id = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('booked', 'confirmed') RETURNING id`, [reservation.id, dataId, id, now.toISOString()]);
        if (!r) throw new RestaurantError(409, "not_open", "This reservation is already seated or closed");
        await releaseClaims(tx, dataId, [reservation.id]);
      }
      if (waiting) {
        const w = await tx.one(`UPDATE rest_waitlist SET status = 'seated', seated_at = NOW(), tab_id = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('waiting', 'ready') RETURNING id`, [waiting.id, dataId, id]);
        if (!w) throw new RestaurantError(409, "not_waiting", "This party is no longer waiting");
      }
      if (tableIds.length > 0) await hold(tx, dataId, tableIds, now, until, id, input.force === true);
      const fee = input.kind === "delivery" ? (input.delivery_fee_minor ?? settings.delivery_fee_minor) : 0;
      if (fee > 0) {
        await tx.rows(`INSERT INTO rest_tab_items (id, user_id, tab_id, name, qty, list_minor, unit_minor, status, source, created_by) VALUES ($1, $2, $3, 'Delivery fee', 1, $4, $4, 'served', 'fee', $5)`, [randomUUID(), dataId, id, fee, actorId]);
      }
    });
  } catch (err) {
    if (err && typeof err === "object" && (err as { code?: string }).code === "23505") {
      const again = await queryOne<TabRow>(`SELECT ${TAB_COLS} FROM rest_tabs WHERE user_id = $1 AND client_uuid = $2`, [dataId, input.client_uuid]);
      if (again) return (await hydrate(dataId, [again]))[0];
    }
    throw err;
  }
  return mustTab(dataId, id);
}

/* ── items ───────────────────────────────────────────────────────────────── */

export const LineSchema = z
  .object({
    item_id: z.string().min(1).max(100),
    qty: z.number().int().min(1).max(100),
    option_ids: z.array(z.string().max(60)).max(40).optional(),
    seat: z.number().int().min(1).max(200).nullable().optional(),
    course: z.number().int().min(1).max(MAX_COURSE).optional(),
    note: z.string().trim().max(200).nullable().optional(),
  })
  .strict();

export const AddItemsSchema = z.object({ lines: z.array(LineSchema).min(1).max(60), client_uuid: z.string().uuid(), fire: z.enum(["first", "all", "none"]).optional() }).strict();

/** Add priced lines (idempotent on the client uuid) and send what should go to the kitchen now. */
export async function addResolved(dataId: string, actorId: string | null, tabId: string, lines: readonly ResolvedLine[], opts: { client_uuid: string; fire: "first" | "all" | "none"; source: "staff" | "qr" }): Promise<TabDTO> {
  const fired = await inTx(async (tx) => {
    const tab = await touchTab(tx, dataId, tabId);
    const base = Date.now();
    let added = 0;
    for (const [i, l] of lines.entries()) {
      const rows = await tx.rows(
        `INSERT INTO rest_tab_items (id, user_id, tab_id, item_id, product_id, name, qty, list_minor, unit_minor, modifiers, seat, course, station_id, status, note, source, client_key, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'held', $14, $15, $16, $17, $18) ON CONFLICT (user_id, client_key) DO NOTHING RETURNING id`,
        [randomUUID(), dataId, tabId, l.item_id, l.product_id, l.name, l.qty, l.priced.list_minor, l.priced.unit_minor, JSON.stringify(l.priced.modifiers), l.seat, l.course, l.station_id, l.note, opts.source, `${opts.client_uuid}:${i}`, actorId, new Date(base + i).toISOString()]
      );
      added += rows.length;
    }
    if (added === 0 || opts.fire === "none") return 0;
    const held = await tx.rows<{ course: number }>(`SELECT course FROM rest_tab_items WHERE user_id = $1 AND tab_id = $2 AND status = 'held'`, [dataId, tabId]);
    const done = await tx.rows<{ course: number }>(`SELECT DISTINCT course FROM rest_tab_items WHERE user_id = $1 AND tab_id = $2 AND status IN ('fired', 'ready', 'served') AND source <> 'fee'`, [dataId, tabId]);
    const courses = opts.fire === "all" ? [...new Set(held.map((h) => Number(h.course)))] : coursesToFire(held.map((h) => Number(h.course)), done.map((d) => Number(d.course)));
    return fire(tx, dataId, tab, courses);
  });
  if (fired > 0) void emitEvent(dataId, { type: "restaurant.order_fired", entity: "rest_tab", entityId: tabId, data: { items: fired, source: opts.source } });
  return mustTab(dataId, tabId);
}

export async function addItems(dataId: string, actorId: string | null, tabId: string, input: z.infer<typeof AddItemsSchema>): Promise<TabDTO> {
  const menu = await loadMenu(dataId);
  const tab = await mustTab(dataId, tabId);
  if (tab.currency !== menu.ctx.currency) throw new RestaurantError(409, "currency_mismatch", `This tab is in ${tab.currency}`);
  return addResolved(dataId, actorId, tabId, resolveLines(menu, input.lines), { client_uuid: input.client_uuid, fire: input.fire ?? "first", source: "staff" });
}

/** Send held items of some courses: one kitchen ticket per station and course. The conditional update means an item is sent once. */
async function fire(tx: Tx, dataId: string, tab: TabRow, courses: readonly number[]): Promise<number> {
  if (courses.length === 0) return 0;
  const groups = await tx.rows<{ station_id: string | null; course: number }>(`SELECT DISTINCT station_id, course FROM rest_tab_items WHERE user_id = $1 AND tab_id = $2 AND status = 'held' AND course = ANY($3::int[]) ORDER BY course`, [dataId, tab.id, [...courses]]);
  let n = 0;
  for (const g of groups) {
    const ticketId = randomUUID();
    const rows = await tx.rows(`UPDATE rest_tab_items SET status = 'fired', ticket_id = $3, fired_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND tab_id = $2 AND status = 'held' AND course = $4 AND COALESCE(station_id, '') = $5 RETURNING id`, [dataId, tab.id, ticketId, Number(g.course), g.station_id ?? ""]);
    if (rows.length === 0) continue;
    n += rows.length;
    await tx.rows(`INSERT INTO rest_tickets (id, user_id, tab_id, station_id, course) VALUES ($1, $2, $3, $4, $5)`, [ticketId, dataId, tab.id, g.station_id, Number(g.course)]);
  }
  if (n > 0) {
    if (tab.kind === "dine_in") await setTableStage(tx, dataId, tab.id, "ordered");
    else await tx.rows(`UPDATE rest_tabs SET fulfil_status = 'preparing' WHERE id = $1 AND user_id = $2 AND fulfil_status = 'new'`, [tab.id, dataId]);
  }
  return n;
}

/** Fire the next waiting course (or everything that waits). */
export async function fireNext(dataId: string, tabId: string, all = false): Promise<{ tab: TabDTO; fired: number }> {
  const fired = await inTx(async (tx) => {
    const tab = await touchTab(tx, dataId, tabId);
    const held = (await tx.rows<{ course: number }>(`SELECT DISTINCT course FROM rest_tab_items WHERE user_id = $1 AND tab_id = $2 AND status = 'held'`, [dataId, tabId])).map((h) => Number(h.course));
    const next = nextCourse(held);
    return next === null ? 0 : fire(tx, dataId, tab, all ? held : [next]);
  });
  if (fired > 0) void emitEvent(dataId, { type: "restaurant.order_fired", entity: "rest_tab", entityId: tabId, data: { items: fired, source: "staff" } });
  return { tab: await mustTab(dataId, tabId), fired };
}

/** A billed item may change only while its bill is still open; the update doubles as the lock against a payment in progress. */
async function lockOpenBill(tx: Tx, dataId: string, billId: string | null): Promise<void> {
  if (!billId) return;
  const b = await tx.one(`UPDATE rest_bills SET updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'open' RETURNING id`, [billId, dataId]);
  if (!b) throw new RestaurantError(409, "bill_locked", "That item is on a bill that is being paid or has been paid");
}

/** Split `qty` units off an item into a row of their own and return the id to work on. */
async function carve(tx: Tx, dataId: string, item: ItemRow, qty: number): Promise<string> {
  if (qty >= Number(item.qty)) return item.id;
  const id = randomUUID();
  const rows = await tx.rows(`UPDATE rest_tab_items SET qty = qty - $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND qty > $3 RETURNING id`, [item.id, dataId, qty]);
  if (rows.length === 0) throw new RestaurantError(409, "item_changed", "The item changed; reload and try again");
  await tx.rows(
    `INSERT INTO rest_tab_items (id, user_id, tab_id, item_id, product_id, name, qty, list_minor, unit_minor, modifiers, seat, course, station_id, status, ticket_id, bill_id, note, source, fired_at, ready_at, created_by, created_at)
     SELECT $3, user_id, tab_id, item_id, product_id, name, $4, list_minor, unit_minor, modifiers, seat, course, station_id, status, ticket_id, bill_id, note, source, fired_at, ready_at, created_by, created_at FROM rest_tab_items WHERE id = $1 AND user_id = $2`,
    [item.id, dataId, id, qty]
  );
  return id;
}

export const VoidSchema = z.object({ item_id: z.string().min(1).max(100), qty: z.number().int().min(1).max(100).optional(), reason: z.string().trim().max(300).optional(), staff_token: z.string().max(300).optional(), approval: z.object({ staff_id: z.string().min(1).max(100), pin: z.string().min(4).max(6) }).strict().optional() }).strict();

/** Take an item off. Anything the kitchen has already been sent needs a reason and a manager. */
export async function voidItem(dataId: string, actor: PosActor, tabId: string, input: z.infer<typeof VoidSchema>): Promise<TabDTO> {
  const before = await queryOne<ItemRow>(`SELECT ${ITEM_COLS} FROM rest_tab_items WHERE id = $1 AND user_id = $2 AND tab_id = $3`, [input.item_id, dataId, tabId]);
  if (!before) throw new RestaurantError(404, "not_found", "Item not found");
  let by = actor.userId;
  if (before.status !== "held") {
    if (!input.reason) throw new RestaurantError(400, "reason_required", "Say why the item is taken off");
    const staff = input.staff_token ? await resolveStaffToken(dataId, input.staff_token) : null;
    if (input.staff_token && !staff) throw new RestaurantError(401, "staff_token_invalid", "Cashier sign-in has expired. Enter your PIN again.");
    try {
      by = (await requireManager(dataId, { userId: actor.userId, role: actor.role, staff }, input.approval)).by;
    } catch (err) {
      if (err instanceof PinError && err.code === "not_manager") throw new RestaurantError(403, "approval_required", "A manager needs to approve this", { reasons: ["void"] });
      throw err;
    }
  }
  const wasHeld = before.status === "held";
  await inTx(async (tx) => {
    await touchTab(tx, dataId, tabId);
    const item = await tx.one<ItemRow>(`SELECT ${ITEM_COLS} FROM rest_tab_items WHERE id = $1 AND user_id = $2 AND tab_id = $3`, [input.item_id, dataId, tabId]);
    if (!item || item.status === "void") throw new RestaurantError(409, "item_changed", "The item was already taken off");
    if (wasHeld && item.status !== "held") throw new RestaurantError(409, "item_changed", "The kitchen has just started this item; reload and try again");
    if (input.qty && input.qty > Number(item.qty)) throw new RestaurantError(400, "invalid_qty", `Only ${item.qty} on this line`);
    await lockOpenBill(tx, dataId, item.bill_id);
    const id = await carve(tx, dataId, item, input.qty ?? Number(item.qty));
    await tx.rows(`UPDATE rest_tab_items SET status = 'void', bill_id = NULL, void_reason = $3, voided_by = $4, voided_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId, input.reason ?? null, by]);
  });
  void recordAudit({ dataId, userId: actor.userId }, { action: "restaurant.item.voided", entity: "rest_tab", entityId: tabId, after: { item: before.name, qty: input.qty ?? before.qty, reason: input.reason ?? null, approved_by: by, sent: !wasHeld } });
  return mustTab(dataId, tabId);
}

export const UpdateTabSchema = z
  .object({ covers: z.number().int().min(1).max(200).optional(), contact_id: z.string().max(100).nullable().optional(), note: z.string().trim().max(600).nullable().optional(), promised_at: z.string().datetime({ offset: true }).nullable().optional(), fulfil_status: z.enum(FULFIL_STATUSES).optional() })
  .strict();

export async function updateTab(dataId: string, tabId: string, patch: z.infer<typeof UpdateTabSchema>): Promise<TabDTO> {
  const tab = await mustTab(dataId, tabId);
  if (patch.contact_id && !(await allOwned(dataId, "crm_contacts", [patch.contact_id]))) throw new RestaurantError(400, "invalid_contact", "Customer not found");
  if (patch.fulfil_status && tab.kind === "dine_in") throw new RestaurantError(400, "invalid_status", "Only takeaway and delivery orders have a delivery status");
  // A takeaway or delivery order is often paid before it is handed over, so its status may move after the tab closed.
  const onlyFulfil = Object.keys(patch).every((k) => k === "fulfil_status");
  const sets: string[] = ["updated_at = NOW()"];
  const params: unknown[] = [tabId, dataId];
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) sets.push(`${k} = $${params.push(v)}`);
  const rows = await query<{ id: string }>(`UPDATE rest_tabs SET ${sets.join(", ")} WHERE id = $1 AND user_id = $2 AND status IN ('open'${onlyFulfil ? ", 'closed'" : ""}) RETURNING id`, params);
  if (rows.length === 0) throw new RestaurantError(409, "tab_closed", "This tab is no longer open");
  return mustTab(dataId, tabId);
}

/* ── tables ──────────────────────────────────────────────────────────────── */

/** Put a tab on other tables (all of them at once). `add` joins tables to the ones it has. */
export async function moveTab(dataId: string, tabId: string, tableIds: readonly string[], opts: { add?: boolean; force?: boolean; now?: Date } = {}): Promise<TabDTO> {
  const wanted = [...new Set(tableIds)].sort();
  if (wanted.length === 0) throw new RestaurantError(400, "table_required", "Choose a table");
  if (!(await allOwned(dataId, "rest_tables", wanted))) throw new RestaurantError(400, "invalid_reference", "Table not found");
  const { settings } = await getContext(dataId);
  const now = opts.now ?? new Date();
  await inTx(async (tx) => {
    const tab = await touchTab(tx, dataId, tabId);
    if (tab.kind !== "dine_in") throw new RestaurantError(400, "not_dine_in", "Only table tabs can be moved");
    const have = parseList(tab.table_ids);
    const next = opts.add ? [...new Set([...have, ...wanted])].sort() : wanted;
    const fresh = next.filter((t) => !have.includes(t));
    const gone = have.filter((t) => !next.includes(t));
    const stage = (await tx.one<{ status: string }>(`SELECT status FROM rest_tables WHERE user_id = $1 AND tab_id = $2 LIMIT 1`, [dataId, tabId]))?.status ?? "seated";
    const until = new Date(now.getTime() + turnMinutes(settings.turn_times, Number(tab.covers)) * 60_000);
    if (fresh.length > 0) {
      await occupyTables(tx, dataId, fresh, tabId, stage);
      await hold(tx, dataId, fresh, now, until, tabId, opts.force === true);
    }
    if (gone.length > 0) {
      await vacateTables(tx, dataId, tabId, "cleaning", gone);
      await releaseClaims(tx, dataId, [tabId], gone);
    }
    await tx.rows(`UPDATE rest_tabs SET table_ids = $3 WHERE id = $1 AND user_id = $2`, [tabId, dataId, JSON.stringify(next)]);
  });
  return mustTab(dataId, tabId);
}

/** Put everything from one tab on another. Refused once the first has bills, so money already taken stays where it is. */
export async function mergeTabs(dataId: string, fromId: string, intoId: string, actorId: string | null): Promise<TabDTO> {
  if (fromId === intoId) throw new RestaurantError(400, "same_tab", "Choose another tab");
  await inTx(async (tx) => {
    // Always locked in the same order, so two opposite merges cannot wait for each other.
    const [a, b] = [fromId, intoId].sort();
    const rows = [await touchTab(tx, dataId, a), await touchTab(tx, dataId, b)];
    const from = rows.find((r) => r.id === fromId) as TabRow;
    const into = rows.find((r) => r.id === intoId) as TabRow;
    if (from.currency !== into.currency) throw new RestaurantError(409, "currency_mismatch", "Those tabs are in different currencies");
    if (await tx.one(`SELECT id FROM rest_bills WHERE user_id = $1 AND tab_id = $2 AND status <> 'void' LIMIT 1`, [dataId, fromId])) throw new RestaurantError(409, "has_bills", "Pay or cancel the split bills of that tab first");
    await tx.rows(`UPDATE rest_tab_items SET tab_id = $3, updated_at = NOW() WHERE user_id = $1 AND tab_id = $2`, [dataId, fromId, intoId]);
    await tx.rows(`UPDATE rest_tickets SET tab_id = $3 WHERE user_id = $1 AND tab_id = $2`, [dataId, fromId, intoId]);
    const tables = [...new Set([...parseList(into.table_ids), ...(into.kind === "dine_in" ? parseList(from.table_ids) : [])])].sort();
    if (into.kind === "dine_in") {
      await tx.rows(`UPDATE rest_tables SET tab_id = $3, updated_at = NOW() WHERE user_id = $1 AND tab_id = $2`, [dataId, fromId, intoId]);
      await tx.rows(`UPDATE rest_table_claims SET owner_id = $3 WHERE user_id = $1 AND owner_id = $2`, [dataId, fromId, intoId]);
    } else {
      await vacateTables(tx, dataId, fromId, "cleaning");
      await releaseClaims(tx, dataId, [fromId]);
    }
    await tx.rows(`UPDATE rest_tabs SET table_ids = $3, covers = covers + $4 WHERE id = $1 AND user_id = $2`, [intoId, dataId, JSON.stringify(tables), from.kind === "dine_in" && into.kind === "dine_in" ? Number(from.covers) : 0]);
    await tx.rows(`UPDATE rest_tabs SET status = 'merged', merged_into = $3, closed_at = NOW() WHERE id = $1 AND user_id = $2`, [fromId, dataId, intoId]);
    // A deposit paid for the merged party stays with its reservation and follows the surviving tab when that one has none.
    await tx.rows(`UPDATE rest_tabs SET reservation_id = COALESCE(reservation_id, $3) WHERE id = $1 AND user_id = $2`, [intoId, dataId, from.reservation_id]);
    await tx.rows(`UPDATE rest_reservations SET tab_id = $3, updated_at = NOW() WHERE user_id = $1 AND tab_id = $2`, [dataId, fromId, intoId]);
    await tx.rows(`UPDATE rest_guest_orders SET tab_id = $3 WHERE user_id = $1 AND tab_id = $2`, [dataId, fromId, intoId]);
  });
  void recordAudit({ dataId, userId: actorId }, { action: "restaurant.tab.merged", entity: "rest_tab", entityId: intoId, after: { from: fromId } });
  return mustTab(dataId, intoId);
}

/** The guests asked for the bill. */
export async function presentBill(dataId: string, tabId: string): Promise<TabDTO> {
  await inTx(async (tx) => {
    await touchTab(tx, dataId, tabId);
    await tx.rows(`UPDATE rest_tabs SET bill_at = COALESCE(bill_at, NOW()) WHERE id = $1 AND user_id = $2`, [tabId, dataId]);
    await setTableStage(tx, dataId, tabId, "bill");
  });
  return mustTab(dataId, tabId);
}

/** A tab opened by mistake: nothing on it, nothing paid. */
export async function cancelTab(dataId: string, tabId: string, actorId: string | null): Promise<TabDTO> {
  await inTx(async (tx) => {
    await touchTab(tx, dataId, tabId);
    if (await tx.one(`SELECT id FROM rest_tab_items WHERE user_id = $1 AND tab_id = $2 AND status <> 'void' AND source <> 'fee' LIMIT 1`, [dataId, tabId])) throw new RestaurantError(409, "has_items", "Take the items off first");
    if (await tx.one(`SELECT id FROM rest_bills WHERE user_id = $1 AND tab_id = $2 AND status IN ('paid', 'paying') LIMIT 1`, [dataId, tabId])) throw new RestaurantError(409, "has_bills", "This tab has paid bills");
    await tx.rows(`UPDATE rest_bills SET status = 'void', updated_at = NOW() WHERE user_id = $1 AND tab_id = $2 AND status = 'open'`, [dataId, tabId]);
    await tx.rows(`UPDATE rest_tabs SET status = 'void', closed_at = NOW() WHERE id = $1 AND user_id = $2`, [tabId, dataId]);
    await vacateTables(tx, dataId, tabId, "cleaning");
    await releaseClaims(tx, dataId, [tabId]);
    await tx.rows(`UPDATE rest_reservations SET status = 'completed', updated_at = NOW() WHERE user_id = $1 AND tab_id = $2 AND status = 'seated'`, [dataId, tabId]);
  });
  void recordAudit({ dataId, userId: actorId }, { action: "restaurant.tab.cancelled", entity: "rest_tab", entityId: tabId });
  await (await import("./deposit-returns")).returnLeftoverDeposits(dataId, tabId);
  return mustTab(dataId, tabId);
}

/* ── splitting ───────────────────────────────────────────────────────────── */

export const SplitSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("whole") }).strict(),
  z.object({ mode: z.literal("equal"), parts: z.number().int().min(2).max(20) }).strict(),
  z.object({ mode: z.literal("seat") }).strict(),
  z.object({ mode: z.literal("items"), bills: z.array(z.object({ label: z.string().trim().min(1).max(60).optional(), items: z.array(z.object({ id: z.string().min(1).max(100), qty: z.number().int().min(1).max(100) }).strict()).min(1).max(100) }).strict()).min(1).max(20) }).strict(),
]);
export type SplitInput = z.infer<typeof SplitSchema>;

/**
 * Make the bills of a tab. Open bills are replaced; paid ones stay. Each unit of
 * an item is on at most one bill, so it can be sold once. "Equal" is one bill
 * paid in several payments: a share of an item cannot be a stock movement.
 */
export async function splitTab(dataId: string, tabId: string, input: SplitInput): Promise<TabDTO> {
  await inTx(async (tx) => {
    const tab = await touchTab(tx, dataId, tabId);
    if (await tx.one(`SELECT id FROM rest_bills WHERE user_id = $1 AND tab_id = $2 AND status = 'paying' LIMIT 1`, [dataId, tabId])) throw new RestaurantError(409, "bill_locked", "A bill of this tab is being paid");
    const cleared = await tx.rows<{ id: string }>(`UPDATE rest_bills SET status = 'void', updated_at = NOW() WHERE user_id = $1 AND tab_id = $2 AND status = 'open' RETURNING id`, [dataId, tabId]);
    if (cleared.length > 0) await tx.rows(`UPDATE rest_tab_items SET bill_id = NULL, updated_at = NOW() WHERE user_id = $1 AND bill_id = ANY($2::text[])`, [dataId, cleared.map((c) => c.id)]);
    const items = await tx.rows<ItemRow>(`SELECT ${ITEM_COLS} FROM rest_tab_items WHERE user_id = $1 AND tab_id = $2 AND status <> 'void' AND bill_id IS NULL ORDER BY created_at ASC, id ASC`, [dataId, tabId]);
    if (items.length === 0) throw new RestaurantError(409, "nothing_to_pay", "There is nothing left to pay");
    let n = Number((await tx.one<{ c: string }>(`SELECT COUNT(*) AS c FROM rest_bills WHERE user_id = $1 AND tab_id = $2 AND status = 'paid'`, [dataId, tabId]))?.c ?? 0);
    // One millisecond apart, so bills always list in the order they were made.
    const base = Date.now();
    const newBill = async (label: string | undefined, seat: number | null, parts: number, ids: readonly string[]): Promise<void> => {
      const id = randomUUID();
      n++;
      await tx.rows(`INSERT INTO rest_bills (id, user_id, tab_id, label, seat, parts, currency, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [id, dataId, tabId, label ?? `Bill ${n}`, seat, parts, tab.currency, new Date(base + n).toISOString()]);
      const rows = await tx.rows(`UPDATE rest_tab_items SET bill_id = $3, updated_at = NOW() WHERE user_id = $1 AND id = ANY($2::text[]) AND bill_id IS NULL AND status <> 'void' RETURNING id`, [dataId, [...ids], id]);
      if (rows.length < ids.length) throw new RestaurantError(409, "item_changed", "The tab changed; reload and try again");
    };
    if (input.mode === "whole" || input.mode === "equal") {
      await newBill(undefined, null, input.mode === "equal" ? input.parts : 1, items.map((i) => i.id));
      return;
    }
    if (input.mode === "seat") {
      const bySeat = new Map<number | null, string[]>();
      for (const i of items) {
        const seat = i.seat === null ? null : Number(i.seat);
        bySeat.set(seat, [...(bySeat.get(seat) ?? []), i.id]);
      }
      const seats = [...bySeat.keys()].sort((a, b) => (a ?? 9999) - (b ?? 9999));
      for (const s of seats) await newBill(s === null ? "Shared" : `Seat ${s}`, s, 1, bySeat.get(s) ?? []);
      return;
    }
    const left = new Map(items.map((i) => [i.id, { row: i, qty: Number(i.qty) }]));
    for (const b of input.bills) {
      const ids: string[] = [];
      for (const want of b.items) {
        const it = left.get(want.id);
        if (!it || want.qty > it.qty) throw new RestaurantError(400, "invalid_split", "An item is on the bills more often than it was ordered");
        const id = await carve(tx, dataId, { ...it.row, qty: it.qty }, want.qty);
        it.qty -= want.qty;
        if (id === want.id) left.delete(want.id);
        ids.push(id);
      }
      await newBill(b.label, null, 1, ids);
    }
    const rest = [...left.values()].map((x) => x.row.id);
    if (rest.length > 0) await newBill("Remaining", null, 1, rest);
  });
  return mustTab(dataId, tabId);
}

/** Put the unpaid bills back together. */
export async function unsplitTab(dataId: string, tabId: string): Promise<TabDTO> {
  await inTx(async (tx) => {
    await touchTab(tx, dataId, tabId);
    const cleared = await tx.rows<{ id: string }>(`UPDATE rest_bills SET status = 'void', updated_at = NOW() WHERE user_id = $1 AND tab_id = $2 AND status = 'open' RETURNING id`, [dataId, tabId]);
    if (cleared.length > 0) await tx.rows(`UPDATE rest_tab_items SET bill_id = NULL, updated_at = NOW() WHERE user_id = $1 AND bill_id = ANY($2::text[])`, [dataId, cleared.map((c) => c.id)]);
  });
  return mustTab(dataId, tabId);
}

