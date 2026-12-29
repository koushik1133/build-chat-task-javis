import { createHash, randomUUID } from "crypto";
import { z } from "zod";
import { Timestamp } from "@/lib/validation/timestamp";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { recordAudit } from "@/lib/audit";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { orgSlugFor } from "@/lib/memberships/plans";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { appOrigin, issueShareToken, resolveShareToken, revokeShareTokens } from "@/lib/share-tokens";
import { allOwned, getContext, inTx, iso, parseList, RestaurantError, type RestaurantContext, type Tx } from "./db";
import { canTakePayments } from "@/lib/payments/resolve";
import { depositPayUrl, dropUnpaidDeposit, forfeitDeposit, matchOrCreateContact, notifyOwner, openDeposit, refundDeposit } from "./deposits";
import { bucketsBetween, daySlots, depositFor, fitSeatings, LIVE_RESERVATION, localMoment, refundable, turnMinutes, type ReservationStatus } from "./pure";
import { WorkLockedError, withWorkLock } from "@/lib/system/work-lock";
import { claimedMap, claimTables, listSeatings, releaseClaims, TableTakenError } from "./tables";

/** Reservations: availability, booking under concurrency, deposits, guest links, reminders and no shows. */

export interface ReservationDTO {
  id: string;
  status: ReservationStatus;
  source: string;
  name: string;
  email: string | null;
  phone: string | null;
  contact_id: string | null;
  party: number;
  starts_at: string;
  ends_at: string;
  table_ids: string[];
  note: string | null;
  staff_note: string | null;
  tab_id: string | null;
  deposit_status: string;
  deposit_minor: number;
  currency: string | null;
  confirmed_at: string | null;
  seated_at: string | null;
  cancelled_at: string | null;
  created_at: string;
}

export interface ReservationRow {
  id: string; user_id: string; status: ReservationStatus; source: string; name: string; email: string | null; phone: string | null; contact_id: string | null; party: number; starts_at: string | Date; ends_at: string | Date;
  table_ids: string; note: string | null; staff_note: string | null; tab_id: string | null; pacing_key: string | null; deposit_status: string; deposit_minor: string | number; currency: string | null; deposit_invoice_id: string | null;
  hold_expires_at: string | Date | null; confirmed_at: string | Date | null; seated_at: string | Date | null; cancelled_at: string | Date | null; created_at: string | Date;
}

export const RESERVATION_COLS =
  "id, user_id, status, source, name, email, phone, contact_id, party, starts_at, ends_at, table_ids, note, staff_note, tab_id, pacing_key, deposit_status, deposit_minor, currency, deposit_invoice_id, hold_expires_at, confirmed_at, seated_at, cancelled_at, created_at";

export function toReservationDTO(r: ReservationRow): ReservationDTO {
  return {
    id: r.id, status: r.status, source: r.source, name: r.name, email: r.email, phone: r.phone, contact_id: r.contact_id, party: Number(r.party), starts_at: iso(r.starts_at) ?? "", ends_at: iso(r.ends_at) ?? "", table_ids: parseList(r.table_ids),
    note: r.note, staff_note: r.staff_note, tab_id: r.tab_id, deposit_status: r.deposit_status, deposit_minor: Number(r.deposit_minor), currency: r.currency, confirmed_at: iso(r.confirmed_at), seated_at: iso(r.seated_at), cancelled_at: iso(r.cancelled_at), created_at: iso(r.created_at) ?? "",
  };
}

export async function getReservation(dataId: string, id: string): Promise<ReservationDTO | null> {
  const r = await queryOne<ReservationRow>(`SELECT ${RESERVATION_COLS} FROM rest_reservations WHERE id = $1 AND user_id = $2`, [id, dataId]);
  return r ? toReservationDTO(r) : null;
}

export async function listReservations(dataId: string, opts: { from?: Date; to?: Date; status?: string | null; limit?: number; cursor?: Cursor | null } = {}): Promise<ReservationDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `SELECT ${RESERVATION_COLS} FROM rest_reservations WHERE user_id = $1`;
  if (opts.from) sql += ` AND starts_at >= $${params.push(opts.from.toISOString())}`;
  if (opts.to) sql += ` AND starts_at < $${params.push(opts.to.toISOString())}`;
  if (opts.status) sql += ` AND status = $${params.push(opts.status)}`;
  const limit = Math.min(Math.max(opts.limit ?? 200, 1), 500);
  if (opts.cursor !== undefined) {
    sql += keysetClause(opts.cursor, params);
    sql += ` ORDER BY ${keysetOrder()} LIMIT $${params.push(limit)}`;
  } else sql += ` ORDER BY starts_at ASC, id ASC LIMIT $${params.push(limit)}`;
  return (await query<ReservationRow>(sql, params)).map(toReservationDTO);
}

/* ── availability ────────────────────────────────────────────────────────── */

export interface SlotDTO {
  starts_at: string;
  available: boolean;
}

/** Start times for one local day and whether a table and the pacing limit still have room. */
export async function availability(dataId: string, ymd: string, party: number, opts: { online: boolean; now?: Date; context?: RestaurantContext }): Promise<SlotDTO[]> {
  const ctx = opts.context ?? (await getContext(dataId));
  const { settings, timezone } = ctx;
  const now = opts.now ?? new Date();
  const earliest = now.getTime() + (opts.online ? settings.min_notice_min * 60_000 : 0);
  const latest = now.getTime() + settings.max_days_ahead * 86_400_000;
  const slots = daySlots(ymd, settings.services, settings.slot_minutes, timezone).filter((s) => s.getTime() >= earliest && (!opts.online || s.getTime() <= latest));
  if (slots.length === 0) return [];
  const turn = turnMinutes(settings.turn_times, party) * 60_000;
  const seatings = fitSeatings(await listSeatings(dataId), party, opts.online);
  const [claimed, pacing] = await Promise.all([
    claimedMap(dataId, slots[0], new Date(slots[slots.length - 1].getTime() + turn)),
    settings.pacing_covers > 0 ? query<{ slot_key: string; covers: number }>(`SELECT slot_key, covers FROM rest_pacing WHERE user_id = $1 AND slot_key = ANY($2::text[])`, [dataId, slots.map((s) => s.toISOString())]) : Promise.resolve([]),
  ]);
  const covers = new Map(pacing.map((p) => [p.slot_key, Number(p.covers)]));
  return slots.map((s) => {
    const need = bucketsBetween(s, new Date(s.getTime() + turn));
    const room = settings.pacing_covers === 0 || (covers.get(s.toISOString()) ?? 0) + party <= settings.pacing_covers;
    const table = seatings.some((x) => x.table_ids.every((t) => !need.some((b) => claimed.get(t)?.has(b))));
    return { starts_at: s.toISOString(), available: room && table };
  });
}

/* ── booking ─────────────────────────────────────────────────────────────── */

async function takePacing(tx: Tx, dataId: string, key: string, party: number, limit: number): Promise<boolean> {
  await tx.rows(`INSERT INTO rest_pacing (id, user_id, slot_key, covers) VALUES ($1, $2, $3, 0) ON CONFLICT (user_id, slot_key) DO NOTHING`, [randomUUID(), dataId, key]);
  const rows = await tx.rows(`UPDATE rest_pacing SET covers = covers + $3, updated_at = NOW() WHERE user_id = $1 AND slot_key = $2 AND ($4::int = 0 OR covers + $3 <= $4) RETURNING id`, [dataId, key, party, limit]);
  return rows.length > 0;
}

async function givePacing(tx: Tx, dataId: string, key: string | null, party: number): Promise<void> {
  if (key) await tx.rows(`UPDATE rest_pacing SET covers = GREATEST(0, covers - $3), updated_at = NOW() WHERE user_id = $1 AND slot_key = $2`, [dataId, key, party]);
}

export interface BookInput {
  name: string;
  email?: string | null;
  phone?: string | null;
  party: number;
  starts_at: string;
  note?: string | null;
  staff_note?: string | null;
  client_uuid: string;
  /** Staff only: exact tables. */
  table_ids?: string[];
  /** Staff only: ignore the pacing limit. */
  force?: boolean;
  contact_id?: string | null;
  /** Staff only: skip the deposit. */
  no_deposit?: boolean;
}

export interface BookResult {
  reservation: ReservationDTO;
  pay_url: string | null;
  manage_url: string | null;
  duplicate: boolean;
}

const SEATING_GONE = "That time has just been taken. Please choose another.";

/**
 * Book a table. Candidates are tried best fit first, each in its own
 * transaction: claiming every 15 minutes of the stay, counting the guests
 * against the pacing limit and writing the reservation commit together or not at all.
 */
export async function book(dataId: string, input: BookInput, opts: BookOpts): Promise<BookResult> {
  return opts.source === "online" ? withGuestCap(dataId, input, opts.now ?? new Date(), () => bookTable(dataId, input, opts)) : bookTable(dataId, input, opts);
}

interface BookOpts {
  source: "online" | "staff";
  actorId?: string | null;
  now?: Date;
}

/** Upcoming online reservations one guest may have. Staff can always add more. */
export const MAX_UPCOMING_PER_GUEST = 3;
const GUEST_WAIT_MS = 10_000;

/** True when this request was already booked: a repeat after a lost answer is not a new booking and meets no limit. */
export async function isRepeatBooking(dataId: string, clientUuid: string): Promise<boolean> {
  return Boolean(await queryOne<{ id: string }>(`SELECT id FROM rest_reservations WHERE user_id = $1 AND client_uuid = $2`, [dataId, clientUuid]));
}

/**
 * Refuse a guest (same email or same phone number) who already has several upcoming online reservations, so one caller
 * cannot fill the evening. Counted while no one else can book for that guest: requests sent together cannot all pass.
 */
async function withGuestCap(dataId: string, input: BookInput, now: Date, work: () => Promise<BookResult>): Promise<BookResult> {
  const email = input.email?.trim().toLowerCase() || null;
  const digits = (input.phone ?? "").replace(/\D/g, "");
  // Shorter than any real number: not enough to say it is the same person.
  const phone = digits.length >= 7 ? digits : null;
  const check = async () => {
    if (await isRepeatBooking(dataId, input.client_uuid)) return work();
    const r = await queryOne<{ n: string | number }>(
      `SELECT COUNT(*) AS n FROM rest_reservations WHERE user_id = $1 AND source = 'online' AND starts_at > $2 AND status = ANY($3::text[])
          AND (lower(email) = $4::text OR regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') = $5::text)`,
      [dataId, now.toISOString(), [...LIVE_RESERVATION], email, phone]
    );
    if (Number(r?.n ?? 0) >= MAX_UPCOMING_PER_GUEST) throw new RestaurantError(409, "too_many_reservations", "You already have several upcoming reservations here. Cancel one first, or contact the restaurant.");
    return work();
  };
  // The names hold a hash, not the address or number. Always the email first, so two callers cannot wait for each other.
  const names = [email && `email:${email}`, phone && `phone:${phone}`].filter((v): v is string => Boolean(v)).map((v) => `dine-guest:${createHash("sha256").update(`${dataId}:${v}`, "utf8").digest("hex")}`);
  try {
    return await names.reduceRight<() => Promise<BookResult>>((inner, name) => () => withWorkLock(name, inner, GUEST_WAIT_MS), check)();
  } catch (err) {
    if (err instanceof WorkLockedError) throw new RestaurantError(409, "busy", "Another booking for you is being made right now. Please try again in a moment.");
    throw err;
  }
}

async function bookTable(dataId: string, input: BookInput, opts: BookOpts): Promise<BookResult> {
  const prior = await queryOne<ReservationRow>(`SELECT ${RESERVATION_COLS} FROM rest_reservations WHERE user_id = $1 AND client_uuid = $2`, [dataId, input.client_uuid]);
  if (prior) return { reservation: toReservationDTO(prior), pay_url: prior.status === "pending_deposit" && prior.deposit_invoice_id ? await depositPayUrl(dataId, prior.deposit_invoice_id) : null, manage_url: null, duplicate: true };

  const ctx = await getContext(dataId);
  const { settings, timezone, currency } = ctx;
  const online = opts.source === "online";
  const now = opts.now ?? new Date();
  const start = new Date(input.starts_at);
  if (Number.isNaN(start.getTime()) || start.getTime() % (15 * 60_000) !== 0) throw new RestaurantError(400, "invalid_time", "Choose one of the times shown");
  if (online) {
    if (!settings.online) throw new RestaurantError(404, "not_found", "Online reservations are closed");
    if (input.party < settings.min_party || input.party > settings.max_party) throw new RestaurantError(400, "party_size", `Online reservations are for ${settings.min_party} to ${settings.max_party} guests`);
    const day = await availability(dataId, localMoment(start, timezone).ymd, input.party, { online: true, now, context: ctx });
    const slot = day.find((s) => s.starts_at === start.toISOString());
    // A slot after midnight belongs to the service of the day before.
    const late = slot ?? (await availability(dataId, localMoment(new Date(start.getTime() - 12 * 3_600_000), timezone).ymd, input.party, { online: true, now, context: ctx })).find((s) => s.starts_at === start.toISOString());
    if (!late) throw new RestaurantError(400, "invalid_time", "Choose one of the times shown");
    if (!late.available) throw new RestaurantError(409, "slot_taken", SEATING_GONE);
  }
  const end = new Date(start.getTime() + turnMinutes(settings.turn_times, input.party) * 60_000);

  let candidates: string[][];
  if (input.table_ids && input.table_ids.length > 0 && !online) {
    if (!(await allOwned(dataId, "rest_tables", input.table_ids))) throw new RestaurantError(400, "invalid_reference", "Table not found");
    candidates = [[...new Set(input.table_ids)]];
  } else candidates = fitSeatings(await listSeatings(dataId), input.party, online).map((s) => s.table_ids);
  if (candidates.length === 0) throw new RestaurantError(409, "no_table", "No table fits that party");
  if (input.contact_id && !(await allOwned(dataId, "crm_contacts", [input.contact_id]))) throw new RestaurantError(400, "invalid_contact", "Customer not found");

  const contactId = input.contact_id ?? (await matchOrCreateContact(dataId, input));
  const deposit = input.no_deposit && !online ? 0 : online ? depositFor(settings, input.party) : 0;
  if (deposit > 0 && !(await canTakePayments(dataId, currency))) throw new RestaurantError(503, "payments_unavailable", "Online payment is not available right now. Please contact us to book.");
  const id = randomUUID();
  const key = start.toISOString();
  let booked = false;
  for (const tableIds of candidates) {
    try {
      await inTx(async (tx) => {
        await claimTables(tx, dataId, tableIds, start, end, { kind: "reservation", id });
        if (!(await takePacing(tx, dataId, key, input.party, online || !input.force ? settings.pacing_covers : 0))) throw new RestaurantError(409, "slot_full", "Too many guests arrive at that time. Please choose another.");
        await tx.rows(
          `INSERT INTO rest_reservations (id, user_id, status, source, name, email, phone, contact_id, party, starts_at, ends_at, table_ids, note, staff_note, client_uuid, pacing_key, deposit_status, deposit_minor, currency, hold_expires_at, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)`,
          [id, dataId, deposit > 0 ? "pending_deposit" : "booked", opts.source, input.name, input.email?.trim().toLowerCase() || null, input.phone?.trim() || null, contactId, input.party, start.toISOString(), end.toISOString(), JSON.stringify(tableIds), input.note?.trim() || null, input.staff_note?.trim() || null, input.client_uuid, key, deposit > 0 ? "due" : "none", deposit, currency, deposit > 0 ? new Date(now.getTime() + settings.deposit_hold_min * 60_000).toISOString() : null, opts.actorId ?? null]
        );
      });
      booked = true;
      break;
    } catch (err) {
      if (err instanceof TableTakenError) continue;
      // The same request twice at once: the first one wrote the row.
      if (err && typeof err === "object" && (err as { code?: string }).code === "23505") return bookTable(dataId, input, opts);
      throw err;
    }
  }
  if (!booked) throw new RestaurantError(409, "slot_taken", input.table_ids?.length ? "That table is already reserved at that time" : SEATING_GONE);

  let payUrl: string | null = null;
  if (deposit > 0) {
    try {
      payUrl = (await openDeposit(dataId, id, { amountMinor: deposit, currency, contactId, description: `Table deposit: ${input.party} guests` })).payUrl;
    } catch (err) {
      await release(dataId, id, "expired", ["pending_deposit"]);
      throw err;
    }
  }
  const reservation = await mustReservation(dataId, id);
  const manage = await manageLink(dataId, reservation);
  void emitEvent(dataId, { type: "reservation.created", entity: "rest_reservation", entityId: id, data: { party: input.party, starts_at: key, source: opts.source, status: reservation.status, contact_id: contactId, deposit_minor: deposit } });
  if (deposit === 0) await mailGuest(dataId, reservation, "confirm", manage);
  return { reservation, pay_url: payUrl, manage_url: manage, duplicate: false };
}

async function mustReservation(dataId: string, id: string): Promise<ReservationDTO> {
  const r = await getReservation(dataId, id);
  if (!r) throw new RestaurantError(404, "not_found", "Reservation not found");
  return r;
}

/** Let go of a live reservation: its tables, its place in the pacing count and any unpaid invoice. Claimed, so it happens once. */
async function release(dataId: string, id: string, to: "cancelled" | "no_show" | "expired", from: readonly ReservationStatus[], reason?: string | null): Promise<ReservationDTO | null> {
  const row = await inTx(async (tx) => {
    const r = await tx.one<ReservationRow>(`UPDATE rest_reservations SET status = $3, cancelled_at = CASE WHEN $3 = 'cancelled' THEN NOW() ELSE cancelled_at END, cancel_reason = COALESCE($5, cancel_reason), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = ANY($4::text[]) RETURNING ${RESERVATION_COLS}`, [id, dataId, to, [...from], reason ?? null]);
    if (!r) return null;
    await releaseClaims(tx, dataId, [id]);
    await givePacing(tx, dataId, r.pacing_key, Number(r.party));
    return r;
  });
  if (!row) return null;
  await dropUnpaidDeposit(dataId, id);
  return toReservationDTO(row);
}

export async function cancelReservation(dataId: string, id: string, opts: { by: "guest" | "staff"; reason?: string | null; now?: Date; refund?: boolean }): Promise<{ reservation: ReservationDTO; refunded: boolean }> {
  const before = await mustReservation(dataId, id);
  const r = await release(dataId, id, "cancelled", LIVE_RESERVATION, opts.reason);
  if (!r) {
    if (before.status === "cancelled") return { reservation: before, refunded: before.deposit_status === "refunded" };
    throw new RestaurantError(409, "not_cancellable", "This reservation can no longer be cancelled");
  }
  const { settings } = await getContext(dataId);
  const giveBack = opts.by === "staff" ? opts.refund !== false : refundable(new Date(r.starts_at), opts.now ?? new Date(), settings.cancel_hours);
  let refunded = false;
  if (r.deposit_status === "paid") {
    if (giveBack) refunded = await refundDeposit(dataId, id, "Reservation cancelled");
    else await forfeitDeposit(dataId, id);
  }
  void emitEvent(dataId, { type: "reservation.cancelled", entity: "rest_reservation", entityId: id, data: { party: r.party, starts_at: r.starts_at, by: opts.by, refunded } });
  await mailGuest(dataId, r, "cancelled", null);
  return { reservation: await mustReservation(dataId, id), refunded };
}

export async function markNoShow(dataId: string, id: string, now: Date = new Date()): Promise<ReservationDTO> {
  const before = await mustReservation(dataId, id);
  if (new Date(before.starts_at).getTime() > now.getTime()) throw new RestaurantError(409, "too_early", "The reservation has not started yet");
  const r = await release(dataId, id, "no_show", ["booked", "confirmed"]);
  if (!r) {
    if (before.status === "no_show") return before;
    throw new RestaurantError(409, "not_open", "This reservation is already closed");
  }
  await forfeitDeposit(dataId, id);
  void emitEvent(dataId, { type: "reservation.no_show", entity: "rest_reservation", entityId: id, data: { party: r.party, starts_at: r.starts_at, contact_id: r.contact_id, deposit_minor: r.deposit_status === "paid" ? r.deposit_minor : 0 } });
  return mustReservation(dataId, id);
}

export async function confirmReservation(dataId: string, id: string): Promise<ReservationDTO> {
  await withRetry(() => query(`UPDATE rest_reservations SET status = 'confirmed', confirmed_at = COALESCE(confirmed_at, NOW()), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'booked'`, [id, dataId]));
  const r = await mustReservation(dataId, id);
  if (r.status !== "confirmed" && r.status !== "seated") throw new RestaurantError(409, "not_open", r.status === "pending_deposit" ? "Pay the deposit first" : "This reservation is closed");
  return r;
}

export const MoveSchema = z
  .object({ starts_at: Timestamp.optional(), party: z.number().int().min(1).max(200).optional(), table_ids: z.array(z.string().min(1).max(100)).min(1).max(8).optional(), staff_note: z.string().trim().max(600).nullable().optional(), force: z.boolean().optional() })
  .strict();

/** Staff change of time, party or tables: the new place is claimed before the old one is given up, in one transaction. */
export async function changeReservation(dataId: string, id: string, patch: z.infer<typeof MoveSchema>): Promise<ReservationDTO> {
  const { settings } = await getContext(dataId);
  const cur = await mustReservation(dataId, id);
  if (!(LIVE_RESERVATION as readonly string[]).includes(cur.status)) throw new RestaurantError(409, "not_open", "Only upcoming reservations can be changed");
  const party = patch.party ?? cur.party;
  const start = new Date(patch.starts_at ?? cur.starts_at);
  if (start.getTime() % (15 * 60_000) !== 0) throw new RestaurantError(400, "invalid_time", "Use a quarter hour");
  const end = new Date(start.getTime() + turnMinutes(settings.turn_times, party) * 60_000);
  const moves = patch.starts_at !== undefined || patch.party !== undefined || patch.table_ids !== undefined;
  if (patch.table_ids && !(await allOwned(dataId, "rest_tables", patch.table_ids))) throw new RestaurantError(400, "invalid_reference", "Table not found");
  const seatings = moves ? fitSeatings(await listSeatings(dataId), party, false).map((s) => s.table_ids) : [];
  const candidates = !moves ? [cur.table_ids] : patch.table_ids ? [[...new Set(patch.table_ids)]] : [...(seatings.some((s) => s.join() === cur.table_ids.join()) ? [cur.table_ids] : []), ...seatings];
  for (const tableIds of candidates) {
    try {
      await inTx(async (tx) => {
        const row = await tx.one<ReservationRow>(
          `UPDATE rest_reservations SET party = $3, starts_at = $4, ends_at = $5, table_ids = $6, staff_note = CASE WHEN $7::boolean THEN $8 ELSE staff_note END, pacing_key = $9, reminder_sent_at = CASE WHEN starts_at <> $4::timestamptz THEN NULL ELSE reminder_sent_at END, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('pending_deposit', 'booked', 'confirmed') RETURNING ${RESERVATION_COLS}`,
          [id, dataId, party, start.toISOString(), end.toISOString(), JSON.stringify(tableIds), patch.staff_note !== undefined, patch.staff_note ?? null, start.toISOString()]
        );
        if (!row) throw new RestaurantError(409, "not_open", "Only upcoming reservations can be changed");
        if (!moves) return;
        await releaseClaims(tx, dataId, [id]);
        await claimTables(tx, dataId, tableIds, start, end, { kind: "reservation", id });
        await givePacing(tx, dataId, new Date(cur.starts_at).toISOString(), cur.party);
        if (!(await takePacing(tx, dataId, start.toISOString(), party, patch.force ? 0 : settings.pacing_covers))) throw new RestaurantError(409, "slot_full", "Too many guests arrive at that time");
      });
      return mustReservation(dataId, id);
    } catch (err) {
      if (err instanceof TableTakenError) continue;
      throw err;
    }
  }
  throw new RestaurantError(409, "slot_taken", "No table is free for that time and party");
}

/** The deposit arrived. Normally the table is already held; a late payment tries to take it again, otherwise the money goes back. */
export async function afterDepositPaid(dataId: string, id: string): Promise<void> {
  const r = await mustReservation(dataId, id);
  if (r.status === "booked") {
    await mailGuest(dataId, r, "confirm", await manageLink(dataId, r));
    return;
  }
  if (r.status !== "expired" && r.status !== "cancelled") return;
  if (r.status === "expired" && new Date(r.starts_at).getTime() > Date.now()) {
    const { settings } = await getContext(dataId);
    const seatings = fitSeatings(await listSeatings(dataId), r.party, true).map((s) => s.table_ids);
    for (const tableIds of seatings) {
      try {
        const ok = await inTx(async (tx) => {
          const row = await tx.one(`UPDATE rest_reservations SET status = 'booked', table_ids = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'expired' RETURNING id`, [id, dataId, JSON.stringify(tableIds)]);
          if (!row) return false;
          await claimTables(tx, dataId, tableIds, new Date(r.starts_at), new Date(r.ends_at), { kind: "reservation", id });
          if (!(await takePacing(tx, dataId, r.starts_at, r.party, settings.pacing_covers))) throw new TableTakenError(tableIds);
          return true;
        });
        if (!ok) return;
        const fresh = await mustReservation(dataId, id);
        await mailGuest(dataId, fresh, "confirm", await manageLink(dataId, fresh));
        return;
      } catch (err) {
        if (!(err instanceof TableTakenError)) throw err;
      }
    }
  }
  const back = await refundDeposit(dataId, id, "The table was no longer available");
  await notifyOwner(dataId, "Late table deposit", back ? `${r.name}'s deposit arrived after the hold ended and the table was gone. It was refunded.` : `${r.name}'s deposit arrived after the hold ended and could not be refunded automatically.`);
  await mailGuest(dataId, r, "cancelled", null);
}

/* ── guest link and messages ─────────────────────────────────────────────── */

export async function manageLink(dataId: string, r: Pick<ReservationDTO, "id" | "starts_at">): Promise<string | null> {
  const slug = await orgSlugFor(dataId);
  if (!slug) return null;
  const days = Math.max(1, Math.ceil((new Date(r.starts_at).getTime() - Date.now()) / 86_400_000) + 2);
  const share = await issueShareToken(dataId, "dine_reservation", r.id, Math.min(days, 400));
  return `${appOrigin()}/dine/${slug}/r/${share.token}`;
}

export async function resolveManageToken(dataId: string, token: string): Promise<ReservationDTO | null> {
  const share = await resolveShareToken("dine_reservation", token);
  return share && share.user_id === dataId ? getReservation(dataId, share.entity_id) : null;
}

export async function mailGuest(dataId: string, r: ReservationDTO, kind: "confirm" | "reminder" | "cancelled", link: string | null): Promise<void> {
  if (!r.email && !r.phone) return;
  try {
    const i18n = await getRecipientI18n(dataId, { contactId: r.contact_id, email: r.email });
    const { getCustomerBranding } = await import("@/lib/branding");
    const vars = { name: r.name, when: i18n.fmt.dateTime(r.starts_at), party: r.party, org: (await getCustomerBranding(dataId)).brand_name, link: link ?? "" };
    const subject = i18n.t(kind === "confirm" ? "public.dine.mail.confirmSubject" : kind === "reminder" ? "public.dine.mail.reminderSubject" : "public.dine.mail.cancelledSubject", vars);
    const body = i18n.t(kind === "confirm" ? "public.dine.mail.confirmBody" : kind === "reminder" ? "public.dine.mail.reminderBody" : "public.dine.mail.cancelledBody", vars);
    if (r.email) await enqueueNotification(dataId, { channel: "email", recipient: r.email, subject, body, data: { kind: `reservation_${kind}`, category: "bookings", reservation_id: r.id, locale: i18n.locale } });
    else if (r.phone) await enqueueNotification(dataId, { channel: "sms", recipient: r.phone, body: `${subject}${link ? ` ${link}` : ""}`, data: { kind: `reservation_${kind}`, category: "bookings", reservation_id: r.id, locale: i18n.locale } });
  } catch (err) {
    console.error(`[restaurant] ${kind} message for ${r.id} failed:`, err);
  }
}

/** Revoke guest links once a reservation is over. */
export async function closeGuestLinks(id: string): Promise<void> {
  await revokeShareTokens("dine_reservation", id).catch(() => undefined);
}

/* ── sweeps (cron) ───────────────────────────────────────────────────────── */

export async function sweepReservations(now: Date, limit = 100): Promise<{ expired: number; reminded: number; no_shows: number }> {
  const out = { expired: 0, reminded: 0, no_shows: 0 };
  const due = await query<{ id: string; user_id: string }>(`SELECT id, user_id FROM rest_reservations WHERE status = 'pending_deposit' AND hold_expires_at < $1 ORDER BY hold_expires_at ASC LIMIT $2`, [now.toISOString(), limit]);
  for (const r of due) if (await release(r.user_id, r.id, "expired", ["pending_deposit"]).catch(() => null)) out.expired++;

  const hours = new Map<string, { remind: number; noShow: number }>();
  const limits = async (dataId: string): Promise<{ remind: number; noShow: number }> => {
    const hit = hours.get(dataId);
    if (hit) return hit;
    const { settings } = await getContext(dataId);
    const v = { remind: settings.reminder_hours, noShow: settings.auto_no_show_min };
    hours.set(dataId, v);
    return v;
  };
  // Page by page: workspaces without reminders leave their rows unmarked and must not hide the others.
  const page = limit * 5;
  let after: { at: string; id: string } | null = { at: now.toISOString(), id: "" };
  for (let i = 0; after && out.reminded < limit && i < 20; i++) {
    const upcoming: ReservationRow[] = await query<ReservationRow>(`SELECT ${RESERVATION_COLS} FROM rest_reservations WHERE status IN ('booked', 'confirmed') AND reminder_sent_at IS NULL AND (starts_at, id) > ($1::timestamptz, $4) AND starts_at > $5 AND starts_at <= $2 ORDER BY starts_at ASC, id ASC LIMIT $3`, [after.at, new Date(now.getTime() + 168 * 3_600_000).toISOString(), page, after.id, now.toISOString()]);
    const tail: ReservationRow | undefined = upcoming.length === page ? upcoming[upcoming.length - 1] : undefined;
    after = tail ? { at: new Date(tail.starts_at).toISOString(), id: tail.id } : null;
    for (const row of upcoming) {
      if (out.reminded >= limit) break;
      const { remind } = await limits(row.user_id);
      const startMs = new Date(row.starts_at).getTime();
      if (remind <= 0 || startMs - now.getTime() > remind * 3_600_000) continue;
      const claimed = await withRetry(() => query<{ id: string }>(`UPDATE rest_reservations SET reminder_sent_at = NOW() WHERE id = $1 AND reminder_sent_at IS NULL AND status IN ('booked', 'confirmed') RETURNING id`, [row.id]));
      // Booked inside the reminder window: the confirmation is the reminder.
      if (claimed.length === 0 || startMs - new Date(row.created_at).getTime() < remind * 3_600_000) continue;
      const r = toReservationDTO(row);
      await mailGuest(row.user_id, r, "reminder", await manageLink(row.user_id, r));
      out.reminded++;
    }
  }

  let from: { at: string; id: string } | null = { at: new Date(now.getTime() - 2 * 86_400_000).toISOString(), id: "" };
  for (let i = 0; from && out.no_shows < limit && i < 20; i++) {
    const overdue: Array<{ id: string; user_id: string; starts_at: string | Date }> = await query<{ id: string; user_id: string; starts_at: string | Date }>(`SELECT id, user_id, starts_at FROM rest_reservations WHERE status IN ('booked', 'confirmed') AND starts_at < $1 AND (starts_at, id) > ($2::timestamptz, $4) ORDER BY starts_at ASC, id ASC LIMIT $3`, [now.toISOString(), from.at, page, from.id]);
    const tail: { id: string; starts_at: string | Date } | undefined = overdue.length === page ? overdue[overdue.length - 1] : undefined;
    from = tail ? { at: new Date(tail.starts_at).toISOString(), id: tail.id } : null;
    for (const r of overdue) {
      const { noShow } = await limits(r.user_id);
      if (noShow <= 0 || now.getTime() - new Date(r.starts_at).getTime() < noShow * 60_000) continue;
      if (await markNoShow(r.user_id, r.id, now).then(() => true).catch(() => false)) out.no_shows++;
    }
  }
  return out;
}

export async function auditReservation(scope: { dataId: string; userId: string | null }, action: string, r: ReservationDTO): Promise<void> {
  await recordAudit({ dataId: scope.dataId, userId: scope.userId }, { action: `reservation.${action}`, entity: "rest_reservation", entityId: r.id, after: { status: r.status, party: r.party, starts_at: r.starts_at } });
}
