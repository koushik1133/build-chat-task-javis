import { createHmac, timingSafeEqual } from "crypto";
import { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { afterFailure, lockState, verifyPinHash } from "@/lib/pos/pins";
import { resolveShareToken } from "@/lib/share-tokens";
import { getSettings, inTx, iso, parseList, RestaurantError } from "./db";
import { ticketAge, type ChosenModifier, type TicketAge } from "./pure";
import { fireNext } from "./tabs";

/**
 * Kitchen screens: a link (token hashed) for some stations, optionally behind a
 * PIN. The PIN is checked once; the screen then carries a short signed pass
 * keyed by the stored PIN hash, so changing the link ends every open screen.
 */

const PASS_MS = 16 * 3_600_000;

interface LinkRow {
  id: string;
  user_id: string;
  name: string;
  station_ids: string;
  pin_hash: string | null;
  pin_failed: number;
  locked_until: string | Date | null;
}

export interface KitchenContext {
  dataId: string;
  linkId: string;
  name: string;
  stationIds: string[];
  needsPin: boolean;
  row: LinkRow;
}

export async function resolveKitchen(token: string): Promise<KitchenContext | null> {
  const share = await resolveShareToken("kitchen", token);
  if (!share) return null;
  const row = await queryOne<LinkRow>(`SELECT id, user_id, name, station_ids, pin_hash, pin_failed, locked_until FROM rest_kitchen_links WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`, [share.entity_id, share.user_id]);
  return row ? { dataId: share.user_id, linkId: row.id, name: row.name, stationIds: parseList(row.station_ids), needsPin: Boolean(row.pin_hash), row } : null;
}

const sign = (row: LinkRow, exp: number): string => createHmac("sha256", row.pin_hash ?? "").update(`kitchen:${row.id}:${exp}`).digest("base64url");

export function checkPass(ctx: KitchenContext, pass: string | null | undefined, now: Date = new Date()): boolean {
  if (!ctx.needsPin) return true;
  const m = /^(\d{10,16})\.([A-Za-z0-9_-]{20,80})$/.exec(pass ?? "");
  if (!m || Number(m[1]) < now.getTime()) return false;
  const want = Buffer.from(sign(ctx.row, Number(m[1])));
  const got = Buffer.from(m[2]);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** Check the PIN (five wrong guesses lock the link for a while). */
export async function unlockKitchen(ctx: KitchenContext, pin: string, now: Date = new Date()): Promise<string> {
  const lock = lockState(ctx.row.locked_until, now);
  if (lock.locked) throw new RestaurantError(429, "locked", "Too many wrong PINs. Wait a few minutes.");
  // Counted before the check, conditionally, so parallel guesses cannot share one attempt.
  const next = afterFailure(Number(ctx.row.pin_failed), now);
  const counted = await withRetry(() => query(`UPDATE rest_kitchen_links SET pin_failed = $3, locked_until = $4, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND pin_failed = $5 RETURNING id`, [ctx.linkId, ctx.dataId, next.failed, next.lockedUntil?.toISOString() ?? null, Number(ctx.row.pin_failed)]));
  if (counted.length === 0) throw new RestaurantError(429, "busy", "Try again");
  if (!verifyPinHash(pin, ctx.row.pin_hash)) throw new RestaurantError(403, "wrong_pin", "Wrong PIN");
  await query(`UPDATE rest_kitchen_links SET pin_failed = 0, locked_until = NULL WHERE id = $1 AND user_id = $2`, [ctx.linkId, ctx.dataId]);
  const exp = now.getTime() + PASS_MS;
  return `${exp}.${sign(ctx.row, exp)}`;
}

export interface KitchenTicket {
  id: string;
  tab_id: string;
  tab_number: string;
  kind: string;
  where: string;
  course: number;
  station: string | null;
  status: "open" | "done";
  recalled: boolean;
  fired_at: string;
  bumped_at: string | null;
  minutes: number;
  age: TicketAge;
  note: string | null;
  /** Courses still waiting on this tab. */
  waiting_courses: number[];
  items: Array<{ id: string; name: string; qty: number; modifiers: string[]; note: string | null; seat: number | null; void: boolean }>;
}

export interface KitchenView {
  name: string;
  now: string;
  warn_min: number;
  late_min: number;
  open: KitchenTicket[];
  done: KitchenTicket[];
}

interface TicketRow { id: string; tab_id: string; station_id: string | null; course: number; status: "open" | "done"; recalls: number; fired_at: string | Date; bumped_at: string | Date | null; number: string; kind: string; table_ids: string; customer_name: string | null; note: string | null }

export async function kitchenView(dataId: string, name: string, stationIds: readonly string[], now: Date = new Date()): Promise<KitchenView> {
  const settings = await getSettings(dataId);
  const filter = stationIds.length > 0 ? ` AND k.station_id = ANY($2::text[])` : "";
  const base = `SELECT k.id, k.tab_id, k.station_id, k.course, k.status, k.recalls, k.fired_at, k.bumped_at, t.number, t.kind, t.table_ids, t.customer_name, t.note FROM rest_tickets k JOIN rest_tabs t ON t.id = k.tab_id AND t.user_id = k.user_id WHERE k.user_id = $1${filter}`;
  const params: unknown[] = stationIds.length > 0 ? [dataId, [...stationIds]] : [dataId];
  const [open, done] = await Promise.all([
    query<TicketRow>(`${base} AND k.status = 'open' ORDER BY k.fired_at ASC, k.id ASC LIMIT 100`, params),
    query<TicketRow>(`${base} AND k.status = 'done' AND k.bumped_at > $${params.length + 1} ORDER BY k.bumped_at DESC LIMIT 12`, [...params, new Date(now.getTime() - 3 * 3_600_000).toISOString()]),
  ]);
  const all = [...open, ...done];
  const [items, held, tables, stations] = await Promise.all([
    all.length > 0 ? query<{ id: string; ticket_id: string; name: string; qty: number; modifiers: string; note: string | null; seat: number | null; status: string }>(`SELECT id, ticket_id, name, qty, modifiers, note, seat, status FROM rest_tab_items WHERE user_id = $1 AND ticket_id = ANY($2::text[]) ORDER BY created_at ASC, id ASC`, [dataId, all.map((t) => t.id)]) : Promise.resolve([]),
    open.length > 0 ? query<{ tab_id: string; course: number }>(`SELECT DISTINCT tab_id, course FROM rest_tab_items WHERE user_id = $1 AND tab_id = ANY($2::text[]) AND status = 'held'`, [dataId, [...new Set(open.map((t) => t.tab_id))]]) : Promise.resolve([]),
    query<{ id: string; name: string }>(`SELECT id, name FROM rest_tables WHERE user_id = $1`, [dataId]),
    query<{ id: string; name: string }>(`SELECT id, name FROM rest_stations WHERE user_id = $1`, [dataId]),
  ]);
  const tableName = new Map(tables.map((t) => [t.id, t.name]));
  const stationName = new Map(stations.map((s) => [s.id, s.name]));
  const view = (t: TicketRow): KitchenTicket => ({
    id: t.id, tab_id: t.tab_id, tab_number: t.number, kind: t.kind, where: t.kind === "dine_in" ? parseList(t.table_ids).map((x) => tableName.get(x) ?? "?").join(" + ") : (t.customer_name ?? t.number), course: Number(t.course),
    station: t.station_id ? (stationName.get(t.station_id) ?? null) : null, status: t.status, recalled: Number(t.recalls) > 0, fired_at: iso(t.fired_at) ?? "", bumped_at: iso(t.bumped_at), ...ticketAge(t.fired_at, t.bumped_at ? new Date(t.bumped_at) : now, settings.kitchen_warn_min, settings.kitchen_late_min), note: t.note,
    waiting_courses: held.filter((h) => h.tab_id === t.tab_id).map((h) => Number(h.course)).sort((a, b) => a - b),
    items: items.filter((i) => i.ticket_id === t.id).map((i) => ({ id: i.id, name: i.name, qty: Number(i.qty), modifiers: parseList<ChosenModifier>(i.modifiers).map((m) => m.name), note: i.note, seat: i.seat === null ? null : Number(i.seat), void: i.status === "void" })),
  });
  return { name, now: now.toISOString(), warn_min: settings.kitchen_warn_min, late_min: settings.kitchen_late_min, open: open.map(view), done: done.map(view) };
}

export const KitchenActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("unlock"), pin: z.string().regex(/^\d{4,6}$/) }).strict(),
  z.object({ action: z.literal("bump"), ticket_id: z.string().min(1).max(100) }).strict(),
  z.object({ action: z.literal("recall"), ticket_id: z.string().min(1).max(100) }).strict(),
  z.object({ action: z.literal("fire_next"), ticket_id: z.string().min(1).max(100) }).strict(),
]);

/** A screen may only act on tickets of its own stations. */
async function ownTicket(dataId: string, stationIds: readonly string[], id: string): Promise<{ id: string; tab_id: string }> {
  const t = await queryOne<{ id: string; tab_id: string; station_id: string | null }>(`SELECT id, tab_id, station_id FROM rest_tickets WHERE id = $1 AND user_id = $2`, [id, dataId]);
  if (!t || (stationIds.length > 0 && !(t.station_id && stationIds.includes(t.station_id)))) throw new RestaurantError(404, "not_found", "Ticket not found");
  return t;
}

export async function bumpTicket(dataId: string, stationIds: readonly string[], id: string): Promise<void> {
  await ownTicket(dataId, stationIds, id);
  await inTx(async (tx) => {
    const t = await tx.one(`UPDATE rest_tickets SET status = 'done', bumped_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'open' RETURNING id`, [id, dataId]);
    if (t) await tx.rows(`UPDATE rest_tab_items SET status = 'ready', ready_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND ticket_id = $2 AND status = 'fired'`, [dataId, id]);
  });
}

export async function recallTicket(dataId: string, stationIds: readonly string[], id: string): Promise<void> {
  await ownTicket(dataId, stationIds, id);
  await inTx(async (tx) => {
    const t = await tx.one(`UPDATE rest_tickets SET status = 'open', bumped_at = NULL, recalls = recalls + 1 WHERE id = $1 AND user_id = $2 AND status = 'done' RETURNING id`, [id, dataId]);
    if (t) await tx.rows(`UPDATE rest_tab_items SET status = 'fired', ready_at = NULL, updated_at = NOW() WHERE user_id = $1 AND ticket_id = $2 AND status = 'ready'`, [dataId, id]);
  });
}

export async function fireNextFromKitchen(dataId: string, stationIds: readonly string[], ticketId: string): Promise<number> {
  const t = await ownTicket(dataId, stationIds, ticketId);
  return (await fireNext(dataId, t.tab_id)).fired;
}
