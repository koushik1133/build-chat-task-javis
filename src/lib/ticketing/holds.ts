import { createHash, randomBytes, randomUUID } from "crypto";
import type { PoolClient } from "pg";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { clientNetwork } from "@/lib/request-limits";
import { hashToken } from "@/lib/share-tokens";
import { priceSelection, resolveAvailability, type EventDTO, type HoldRequest, type HoldStatus, type PricedLine } from "./pure";
import { accessCodeHash, eventRemaining, holdMinutes, listTicketTypes, publicType, TicketingError, type TicketTypeRecord } from "./store";

/**
 * Ticket holds: a cart reservation with an expiry. Seats are taken with
 * conditional decrements inside one transaction —
 *   ticket_types.remaining  >= qty   (per type, NULL = unlimited)
 *   ticketed_events.seats_taken + seats <= capacity
 * — so two buyers racing for the last seat cannot both succeed: the second
 * UPDATE matches no row (Postgres re-checks the predicate after the first
 * commit; on DSQL the loser gets an OCC conflict, is retried by withRetry and
 * then fails the predicate). Releasing a hold gives the seats back exactly once
 * (claimed by a conditional status UPDATE).
 */

export type HoldLine = PricedLine;

export interface HoldDTO {
  id: string;
  event_id: string;
  status: HoldStatus;
  lines: HoldLine[];
  seats: number;
  expires_at: string;
  order_id: string | null;
  buyer_email: string | null;
  created_at: string;
}

interface HoldRow {
  id: string;
  user_id: string;
  event_id: string;
  status: string;
  lines: string;
  seats: number;
  expires_at: string | Date;
  order_id: string | null;
  buyer_email: string | null;
  created_at: string | Date;
}

const HOLD_COLS = "id, user_id, event_id, status, lines, seats, expires_at, order_id, buyer_email, created_at";

export function parseHoldLines(raw: string | null): HoldLine[] {
  try {
    const v: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(v)) return [];
    return v.filter((l): l is HoldLine => Boolean(l) && typeof l === "object" && typeof (l as HoldLine).ticket_type_id === "string" && Number.isInteger((l as HoldLine).qty));
  } catch {
    return [];
  }
}

function toHoldDTO(r: HoldRow): HoldDTO {
  return {
    id: r.id,
    event_id: r.event_id,
    status: r.status as HoldStatus,
    lines: parseHoldLines(r.lines),
    seats: Number(r.seats),
    expires_at: new Date(r.expires_at).toISOString(),
    order_id: r.order_id,
    buyer_email: r.buyer_email,
    created_at: new Date(r.created_at).toISOString(),
  };
}

export async function getHold(dataId: string, id: string): Promise<HoldDTO | null> {
  const r = await queryOne<HoldRow>(`SELECT ${HOLD_COLS} FROM ticket_holds WHERE id = $1 AND user_id = $2`, [id, dataId]);
  return r ? toHoldDTO(r) : null;
}

export async function getHoldByToken(dataId: string, token: string): Promise<HoldDTO | null> {
  if (!/^[A-Za-z0-9_-]{10,128}$/.test(token)) return null;
  const r = await queryOne<HoldRow>(`SELECT ${HOLD_COLS} FROM ticket_holds WHERE token_hash = $1 AND user_id = $2`, [hashToken(token), dataId]);
  return r ? toHoldDTO(r) : null;
}

export async function getHoldForOrder(dataId: string, orderId: string): Promise<HoldDTO | null> {
  const r = await queryOne<HoldRow>(`SELECT ${HOLD_COLS} FROM ticket_holds WHERE user_id = $1 AND order_id = $2 ORDER BY created_at DESC LIMIT 1`, [dataId, orderId]);
  return r ? toHoldDTO(r) : null;
}

/** Ticket types an access code unlocks (hidden types only). */
export function unlockedBy(types: readonly TicketTypeRecord[], code: string | undefined): Set<string> {
  const out = new Set<string>();
  if (!code?.trim()) return out;
  for (const t of types) if (t.access_code_hash && t.access_code_hash === accessCodeHash(t.id, code)) out.add(t.id);
  return out;
}

/** Take seats inside a transaction; throws TicketingError("sold_out") (rolling back) when any predicate fails. */
async function takeSeats(client: PoolClient, dataId: string, eventId: string, lines: readonly { ticket_type_id: string; qty: number; name?: string }[], seats: number): Promise<void> {
  // Fixed lock order (by type id) so two multi-type holds can never deadlock each other.
  for (const l of [...lines].sort((x, y) => x.ticket_type_id.localeCompare(y.ticket_type_id))) {
    const r = await client.query(
      `UPDATE ticket_types SET remaining = CASE WHEN remaining IS NULL THEN NULL ELSE remaining - $3 END, updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND active = TRUE AND (remaining IS NULL OR remaining >= $3) RETURNING id`,
      [l.ticket_type_id, dataId, l.qty]
    );
    if (r.rowCount === 0) throw new TicketingError("sold_out", `${l.name ?? "That ticket"} just sold out`, 409, { ticket_type_id: l.ticket_type_id });
  }
  const e = await client.query(
    `UPDATE ticketed_events SET seats_taken = seats_taken + $3, updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status = 'published' AND (capacity IS NULL OR seats_taken + $3 <= capacity) RETURNING id`,
    [eventId, dataId, seats]
  );
  if (e.rowCount === 0) throw new TicketingError("sold_out", "The event just sold out", 409);
}

async function giveBackSeats(client: PoolClient, dataId: string, eventId: string, lines: readonly HoldLine[], seats: number): Promise<void> {
  for (const l of lines) {
    await client.query(`UPDATE ticket_types SET remaining = remaining + $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND remaining IS NOT NULL`, [l.ticket_type_id, dataId, l.qty]);
  }
  await client.query(`UPDATE ticketed_events SET seats_taken = GREATEST(0, seats_taken - $3), updated_at = NOW() WHERE id = $1 AND user_id = $2`, [eventId, dataId, seats]);
}

export interface CreateHoldResult {
  token: string;
  hold: HoldDTO;
}

/** Live reservations one client may have open for one event (a household or office behind one address included). */
export const MAX_CLIENT_HOLDS = 6;
/** Requests whose address is unknown share one bucket, so that bucket is wider. */
export const MAX_UNKNOWN_CLIENT_HOLDS = 100;

/** Stable, non-reversible key for a client at one event. `ip` must come from the trusted client address. */
export function holdClientKey(dataId: string, eventId: string, ip: string): string {
  return createHash("sha256").update(`ticket-hold:${dataId}:${eventId}:${clientNetwork(ip)}`, "utf8").digest("hex");
}

/** Write (and so lock) the row that stands for one client, or one free-ticket email address, at one event. */
async function lockClientRow(client: PoolClient, dataId: string, eventId: string, key: string): Promise<void> {
  await client.query(
    `INSERT INTO ticket_hold_clients (id, user_id, event_id, touched_at) VALUES ($1, $2, $3, clock_timestamp()) ON CONFLICT (id) DO UPDATE SET touched_at = clock_timestamp()`,
    [key, dataId, eventId]
  );
}

/**
 * Refuse a hold over the client's cap. Runs inside the hold's transaction after writing the client's row:
 * on Postgres the second of two concurrent holds waits for that row and then counts the first; on DSQL the
 * second conflicts and is retried. Either way two requests can never both see room for the last hold.
 */
async function claimClientSlot(client: PoolClient, dataId: string, eventId: string, key: string, max: number): Promise<void> {
  await lockClientRow(client, dataId, eventId, key);
  const r = await client.query<{ n: string }>(`SELECT COUNT(*) AS n FROM ticket_holds WHERE client_key = $1 AND user_id = $2 AND status IN ('active', 'ordered') AND expires_at > clock_timestamp()`, [key, dataId]);
  if (Number(r.rows[0]?.n ?? 0) >= max) throw new TicketingError("too_many_holds", "You already have several reservations open for this event. Finish or release one first.", 429);
}

/** Validate + price the selection, then atomically take the seats and record the hold. */
export async function createHold(dataId: string, event: EventDTO, input: HoldRequest, now: Date = new Date(), opts: { clientIp?: string | null } = {}): Promise<CreateHoldResult> {
  if (event.status !== "published") throw new TicketingError("not_on_sale", "Tickets are not on sale", 409);
  if (new Date(event.ends_at).getTime() <= now.getTime()) throw new TicketingError("event_over", "This event has ended", 409);
  const types = await listTicketTypes(dataId, event.id);
  const avail = resolveAvailability(types, { now, eventRemaining: eventRemaining(event) });
  const priced = priceSelection(input.lines, types.map(publicType), avail, unlockedBy(types, input.access_code));
  if (priced.problems.length > 0) {
    const soldOut = priced.problems.every((p) => p.code === "sold_out");
    throw new TicketingError(soldOut ? "sold_out" : "selection_invalid", priced.problems[0].message, soldOut ? 409 : 400, { problems: priced.problems });
  }
  const token = randomBytes(24).toString("base64url");
  const id = randomUUID();
  const expiresAt = new Date(now.getTime() + holdMinutes(event) * 60_000);
  const ip = opts.clientIp ?? null;
  const clientKey = ip ? holdClientKey(dataId, event.id, ip) : null;
  await withRetry(() =>
    transaction(async (client) => {
      if (clientKey) await claimClientSlot(client, dataId, event.id, clientKey, ip === "unknown" ? MAX_UNKNOWN_CLIENT_HOLDS : MAX_CLIENT_HOLDS);
      await takeSeats(client, dataId, event.id, priced.lines, priced.seats);
      await client.query(
        `INSERT INTO ticket_holds (id, user_id, event_id, token_hash, status, lines, seats, expires_at, client_key) VALUES ($1, $2, $3, $4, 'active', $5, $6, $7, $8)`,
        [id, dataId, event.id, hashToken(token), JSON.stringify(priced.lines), priced.seats, expiresAt.toISOString(), clientKey]
      );
    })
  );
  return { token, hold: (await getHold(dataId, id)) as HoldDTO };
}

/**
 * Release a hold (buyer abandoned, expired, order cancelled before payment).
 * The status claim and the seat give-back commit together, so seats return once.
 */
export async function releaseHold(dataId: string, holdId: string, to: "released" | "expired" = "released", fromStatuses: readonly HoldStatus[] = ["active", "ordered"]): Promise<boolean> {
  let released = false;
  await withRetry(() =>
    transaction(async (client) => {
      released = false;
      const r = await client.query<{ event_id: string; lines: string; seats: number }>(
        `UPDATE ticket_holds SET status = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = ANY($4) RETURNING event_id, lines, seats`,
        [holdId, dataId, to, [...fromStatuses]]
      );
      const row = r.rows[0];
      if (!row) return;
      await giveBackSeats(client, dataId, row.event_id, parseHoldLines(row.lines), Number(row.seats));
      released = true;
    })
  );
  return released;
}

/** Hold → order link once checkout created the order; extends the expiry for the payment step. */
export async function claimHoldForOrder(dataId: string, holdId: string, orderId: string, buyerEmail: string, minutes: number): Promise<boolean> {
  const rows = await withRetry(() =>
    query<{ id: string }>(
      `UPDATE ticket_holds SET status = 'ordered', order_id = $3, buyer_email = $4, expires_at = $5, updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND status = 'active' AND expires_at > NOW() RETURNING id`,
      [holdId, dataId, orderId, buyerEmail, new Date(Date.now() + minutes * 60_000).toISOString()]
    )
  );
  return rows.length > 0;
}

/** Free tickets one email address may take for one event over several orders. */
export const MAX_FREE_TICKETS_PER_EMAIL = 10;
/** Free tickets one network may take for one event in a day. Wide, because a school or an office shares one address. */
export const MAX_FREE_TICKETS_PER_CLIENT = 60;
/** The bucket shared by everyone whose address is unknown. */
export const MAX_FREE_TICKETS_UNKNOWN_CLIENT = 600;

const LIVE_FREE_ORDER = `h.user_id = $1 AND h.event_id = $2 AND h.status IN ('ordered', 'converted') AND o.total_minor = 0 AND o.status IN ('pending_payment', 'paid', 'fulfilled')`;

/** Pure rule: a first free order is limited only by the event's own per-order maximum, later ones by the cap. */
export function overFreeCap(held: number, seats: number, max: number): boolean {
  return held > 0 && held + seats > max;
}

/**
 * The claim for an order with nothing to pay. Such an order is settled at once, so nothing else stops one visitor from
 * taking every seat of a free event: count what this email address and this network already took, and refuse above the
 * caps. The rows written first make two orders at once wait for each other, so both cannot pass.
 */
export async function claimFreeHold(dataId: string, eventId: string, holdId: string, orderId: string, buyerEmail: string, minutes: number): Promise<boolean> {
  const email = buyerEmail.trim().toLowerCase();
  const emailKey = createHash("sha256").update(`ticket-free-email:${dataId}:${eventId}:${email}`, "utf8").digest("hex");
  let claimed = false;
  await withRetry(() =>
    transaction(async (client) => {
      claimed = false;
      const hold = (await client.query<{ seats: number; client_key: string | null }>(`SELECT seats, client_key FROM ticket_holds WHERE id = $1 AND user_id = $2 AND event_id = $3`, [holdId, dataId, eventId])).rows[0];
      if (!hold) return;
      const seats = Number(hold.seats);
      // Fixed order, so two orders that share both rows cannot deadlock.
      for (const key of [emailKey, ...(hold.client_key ? [hold.client_key] : [])].sort()) await lockClientRow(client, dataId, eventId, key);
      const taken = async (where: string, value: string) =>
        Number((await client.query<{ n: string }>(`SELECT COALESCE(SUM(h.seats), 0) AS n FROM ticket_holds h JOIN orders o ON o.id = h.order_id AND o.user_id = h.user_id WHERE ${LIVE_FREE_ORDER} AND ${where}`, [dataId, eventId, value])).rows[0]?.n ?? 0);
      if (overFreeCap(await taken("lower(h.buyer_email) = $3", email), seats, MAX_FREE_TICKETS_PER_EMAIL)) {
        throw new TicketingError("free_ticket_limit", "This email address already has free tickets for this event, and more would go over the limit for one person. Please contact the organiser.", 409);
      }
      if (hold.client_key) {
        const max = hold.client_key === holdClientKey(dataId, eventId, "unknown") ? MAX_FREE_TICKETS_UNKNOWN_CLIENT : MAX_FREE_TICKETS_PER_CLIENT;
        if (overFreeCap(await taken("h.client_key = $3 AND o.created_at > clock_timestamp() - INTERVAL '24 hours'", hold.client_key), seats, max)) {
          throw new TicketingError("free_ticket_limit", "Too many free tickets were taken from your network today. Please contact the organiser.", 409);
        }
      }
      const r = await client.query(
        `UPDATE ticket_holds SET status = 'ordered', order_id = $3, buyer_email = $4, expires_at = $5, updated_at = NOW()
          WHERE id = $1 AND user_id = $2 AND status = 'active' AND expires_at > NOW() RETURNING id`,
        [holdId, dataId, orderId, buyerEmail, new Date(Date.now() + minutes * 60_000).toISOString()]
      );
      claimed = (r.rowCount ?? 0) > 0;
    })
  );
  return claimed;
}

/** Undo a claim when checkout fails after it (the hold goes back to active with its old expiry window). */
export async function unclaimHold(dataId: string, holdId: string, orderId: string): Promise<void> {
  await query(`UPDATE ticket_holds SET status = 'active', order_id = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'ordered' AND order_id = $3`, [holdId, dataId, orderId]);
}

/**
 * Paid: the hold's seats become tickets. When the hold already lapsed (payment
 * landed after the expiry sweep gave the seats back) the seats are taken again
 * unconditionally — the buyer has paid, so the sale stands — and this is logged.
 */
export async function convertHold(dataId: string, holdId: string): Promise<"converted" | "retaken" | "noop"> {
  let outcome = "noop" as "converted" | "retaken" | "noop";
  await withRetry(() =>
    transaction(async (client) => {
      outcome = "noop";
      const r = await client.query(`UPDATE ticket_holds SET status = 'converted', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('active', 'ordered') RETURNING id`, [holdId, dataId]);
      if ((r.rowCount ?? 0) > 0) {
        outcome = "converted";
        return;
      }
      const lapsed = await client.query<{ event_id: string; lines: string; seats: number }>(
        `UPDATE ticket_holds SET status = 'converted', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('expired', 'released') RETURNING event_id, lines, seats`,
        [holdId, dataId]
      );
      const row = lapsed.rows[0];
      if (!row) return;
      for (const l of parseHoldLines(row.lines)) {
        await client.query(`UPDATE ticket_types SET remaining = remaining - $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND remaining IS NOT NULL`, [l.ticket_type_id, dataId, l.qty]);
      }
      await client.query(`UPDATE ticketed_events SET seats_taken = seats_taken + $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [row.event_id, dataId, Number(row.seats)]);
      outcome = "retaken";
    })
  );
  if (outcome === "retaken") console.warn(`[ticketing] hold ${holdId} was paid after it lapsed; seats re-taken (capacity may be exceeded)`);
  return outcome;
}

/**
 * A lapsed hold whose payment arrived late, taken back only when the seats are still free
 * (same guards as a new hold). False when they are not, or the hold is in another state.
 */
export async function retakeLapsedHold(dataId: string, holdId: string): Promise<boolean> {
  let taken = false;
  try {
    await withRetry(() =>
      transaction(async (client) => {
        taken = false;
        const r = await client.query<{ event_id: string; lines: string; seats: number }>(
          `UPDATE ticket_holds SET status = 'converted', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('expired', 'released') RETURNING event_id, lines, seats`,
          [holdId, dataId]
        );
        const row = r.rows[0];
        if (!row) return;
        await takeSeats(client, dataId, row.event_id, parseHoldLines(row.lines), Number(row.seats));
        taken = true;
      })
    );
  } catch (err) {
    if (err instanceof TicketingError) return false;
    throw err;
  }
  return taken;
}

/** Give one seat back (refunded / voided ticket of a converted hold). */
export async function releaseSeat(dataId: string, eventId: string, ticketTypeId: string): Promise<void> {
  await withRetry(() =>
    transaction(async (client) => {
      await giveBackSeats(client, dataId, eventId, [{ ticket_type_id: ticketTypeId, qty: 1, name: "", unit_minor: 0, tax_rate_id: null }], 1);
    })
  );
}

/** Holds past their expiry (global, for the cron sweep). */
export async function dueHolds(limit = 200, now: Date = new Date()): Promise<Array<{ id: string; user_id: string; status: HoldStatus; order_id: string | null }>> {
  return query<{ id: string; user_id: string; status: HoldStatus; order_id: string | null }>(
    `SELECT id, user_id, status, order_id FROM ticket_holds WHERE status IN ('active', 'ordered') AND expires_at < $1 ORDER BY expires_at ASC LIMIT $2`,
    [now.toISOString(), Math.min(Math.max(limit, 1), 1000)]
  );
}
