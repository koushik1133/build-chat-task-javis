import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { getCustomerBranding } from "@/lib/branding";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { getContext, iso, RestaurantError } from "./db";
import { fitSeatings, quoteWait, turnMinutes, type WaitlistStatus } from "./pure";
import { listSeatings, listTables } from "./tables";

/** Walk-in waitlist: a quoted time from what is on the floor, and a text when the table is ready. */

export interface WaitlistDTO {
  id: string;
  name: string;
  phone: string | null;
  party: number;
  quoted_min: number;
  note: string | null;
  status: WaitlistStatus;
  notified_at: string | null;
  created_at: string;
}
interface Row { id: string; name: string; phone: string | null; party: number; quoted_min: number; note: string | null; status: WaitlistStatus; notified_at: string | Date | null; created_at: string | Date }
const COLS = "id, name, phone, party, quoted_min, note, status, notified_at, created_at";
const toDTO = (r: Row): WaitlistDTO => ({ ...r, party: Number(r.party), quoted_min: Number(r.quoted_min), notified_at: iso(r.notified_at), created_at: iso(r.created_at) ?? "" });

export const WaitlistSchema = z.object({ name: z.string().trim().min(1).max(120), phone: z.string().trim().max(40).nullable().optional(), party: z.number().int().min(1).max(100), quoted_min: z.number().int().min(0).max(600).optional(), note: z.string().trim().max(300).nullable().optional() }).strict();

export async function listWaitlist(dataId: string): Promise<WaitlistDTO[]> {
  return (await query<Row>(`SELECT ${COLS} FROM rest_waitlist WHERE user_id = $1 AND status IN ('waiting', 'ready') ORDER BY created_at ASC LIMIT 200`, [dataId])).map(toDTO);
}

/** Suggested wait for a party: the tables that fit, when they should come free, and who is already waiting for them. */
export async function suggestWait(dataId: string, party: number, now: Date = new Date()): Promise<number> {
  const { settings } = await getContext(dataId);
  const [tables, seatings, waiting, tabs] = await Promise.all([
    listTables(dataId),
    listSeatings(dataId),
    listWaitlist(dataId),
    query<{ id: string; opened_at: string | Date; covers: number }>(`SELECT id, opened_at, covers FROM rest_tabs WHERE user_id = $1 AND status = 'open' AND kind = 'dine_in' LIMIT 1000`, [dataId]),
  ]);
  const byId = new Map(tables.map((t) => [t.id, t]));
  const tabById = new Map(tabs.map((t) => [t.id, t]));
  const held = new Set(
    (await query<{ table_id: string }>(`SELECT DISTINCT table_id FROM rest_table_claims WHERE user_id = $1 AND owner_kind = 'reservation' AND bucket >= $2 AND bucket <= $3`, [dataId, Math.floor(now.getTime() / 900_000), Math.floor((now.getTime() + settings.reserved_lead_min * 60_000) / 900_000)])).map((r) => r.table_id)
  );
  let free = 0;
  const freeIn: number[] = [];
  for (const s of fitSeatings(seatings, party, false).filter((x) => x.table_ids.length === 1)) {
    const t = byId.get(s.table_ids[0]);
    if (!t || held.has(t.id)) continue;
    const tab = t.tab_id ? tabById.get(t.tab_id) : null;
    if (tab) freeIn.push(Math.round((new Date(tab.opened_at).getTime() + turnMinutes(settings.turn_times, Number(tab.covers)) * 60_000 - now.getTime()) / 60_000));
    else if (t.status === "free") free++;
    else freeIn.push(5);
  }
  return quoteWait(free, freeIn, waiting.filter((w) => w.party <= party + 2).length);
}

export async function addWaiting(dataId: string, input: z.infer<typeof WaitlistSchema>, actorId: string | null): Promise<WaitlistDTO> {
  const id = randomUUID();
  const quoted = input.quoted_min ?? (await suggestWait(dataId, input.party));
  await query(`INSERT INTO rest_waitlist (id, user_id, name, phone, party, quoted_min, note, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [id, dataId, input.name, input.phone || null, input.party, quoted, input.note || null, actorId]);
  const r = await queryOne<Row>(`SELECT ${COLS} FROM rest_waitlist WHERE id = $1 AND user_id = $2`, [id, dataId]);
  if (!r) throw new Error("Waitlist entry vanished");
  return toDTO(r);
}

/** Tell the party their table is ready. Claimed, so two hosts pressing at once send one text. */
export async function notifyReady(dataId: string, id: string): Promise<{ entry: WaitlistDTO; texted: boolean }> {
  const rows = await withRetry(() => query<Row>(`UPDATE rest_waitlist SET status = 'ready', notified_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'waiting' RETURNING ${COLS}`, [id, dataId]));
  if (rows.length === 0) throw new RestaurantError(409, "not_waiting", "This party has already been called");
  const w = toDTO(rows[0]);
  let texted = false;
  if (w.phone) {
    const [i18n, branding] = await Promise.all([getRecipientI18n(dataId), getCustomerBranding(dataId)]);
    texted = await enqueueNotification(dataId, { channel: "sms", recipient: w.phone, body: i18n.t("public.dine.mail.tableReady", { name: w.name, org: branding.brand_name }), data: { kind: "waitlist_ready", category: "bookings", waitlist_id: w.id, locale: i18n.locale } })
      .then(() => true)
      .catch((err) => {
        console.error("[restaurant] waitlist text failed:", err);
        return false;
      });
  }
  void emitEvent(dataId, { type: "restaurant.waitlist_ready", entity: "rest_waitlist", entityId: id, data: { party: w.party, quoted_min: w.quoted_min, waited_min: Math.round((Date.now() - new Date(w.created_at).getTime()) / 60_000) } });
  return { entry: w, texted };
}

export async function leaveWaiting(dataId: string, id: string): Promise<void> {
  const rows = await withRetry(() => query(`UPDATE rest_waitlist SET status = 'left', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('waiting', 'ready') RETURNING id`, [id, dataId]));
  if (rows.length === 0) throw new RestaurantError(409, "not_waiting", "This party is no longer waiting");
}
