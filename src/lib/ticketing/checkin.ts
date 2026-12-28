import { randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { appOrigin, issueShareToken, resolveShareToken, revokeShareTokens } from "@/lib/share-tokens";
import { formatTicketCode, type EventDTO, type ScanInput, type ScanResult } from "./pure";
import { parseScan } from "./qr-sign";
import { getEvent, TicketingError } from "./store";
import { TICKET_COLS, TICKET_FROM, toTicketDTO } from "./tickets";

/**
 * Door check-in through a `checkin` share link (/checkin/<token>, no account,
 * like crew mode). A link is bound to one event (+ optional gate label).
 * Scans are idempotent per (link, client_scan_id) so the offline queue can
 * replay safely; a second scan of the same ticket reports `duplicate` with
 * when/where it was first admitted.
 */

export interface CheckinLinkDTO {
  id: string;
  event_id: string;
  label: string;
  gate: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

interface LinkRow {
  id: string;
  user_id: string;
  event_id: string;
  label: string;
  gate: string | null;
  revoked_at: string | Date | null;
  last_used_at: string | Date | null;
  created_at: string | Date;
}

const iso = (v: string | Date | null) => (v ? new Date(v).toISOString() : null);
const toLink = (r: LinkRow): CheckinLinkDTO => ({ id: r.id, event_id: r.event_id, label: r.label, gate: r.gate, revoked_at: iso(r.revoked_at), last_used_at: iso(r.last_used_at), created_at: iso(r.created_at) ?? "" });

export async function listCheckinLinks(dataId: string, eventId: string): Promise<CheckinLinkDTO[]> {
  return (await query<LinkRow>(`SELECT id, user_id, event_id, label, gate, revoked_at, last_used_at, created_at FROM ticket_checkin_links WHERE user_id = $1 AND event_id = $2 ORDER BY created_at DESC`, [dataId, eventId])).map(toLink);
}

/** New door-staff link; the raw token is returned once. Valid until two days after the event ends. */
export async function createCheckinLink(dataId: string, eventId: string, input: { label: string; gate?: string | null }, actorId: string | null): Promise<{ link: CheckinLinkDTO; url: string; token: string }> {
  const e = await getEvent(dataId, eventId);
  if (!e) throw new TicketingError("not_found", "Event not found", 404);
  if (e.status === "cancelled") throw new TicketingError("cancelled", "The event is cancelled", 409);
  const id = randomUUID();
  await query(`INSERT INTO ticket_checkin_links (id, user_id, event_id, label, gate, created_by) VALUES ($1, $2, $3, $4, $5, $6)`, [id, dataId, eventId, input.label.trim().slice(0, 120), input.gate?.trim().slice(0, 60) || null, actorId]);
  const ttl = Math.max(1, Math.ceil((new Date(e.ends_at).getTime() - Date.now()) / 86_400_000) + 2);
  const share = await issueShareToken(dataId, "checkin", id, Math.min(ttl, 800));
  const row = await queryOne<LinkRow>(`SELECT id, user_id, event_id, label, gate, revoked_at, last_used_at, created_at FROM ticket_checkin_links WHERE id = $1`, [id]);
  return { link: toLink(row as LinkRow), url: `${appOrigin()}/checkin/${share.token}`, token: share.token };
}

export async function revokeCheckinLink(dataId: string, linkId: string): Promise<boolean> {
  const rows = await query<{ id: string }>(`UPDATE ticket_checkin_links SET revoked_at = NOW() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id`, [linkId, dataId]);
  if (rows.length > 0) await revokeShareTokens("checkin", linkId);
  return rows.length > 0;
}

export interface DoorContext {
  dataId: string;
  link: CheckinLinkDTO;
  event: EventDTO;
}

export async function resolveDoorToken(token: string): Promise<DoorContext | null> {
  const share = await resolveShareToken("checkin", token);
  if (!share) return null;
  const row = await queryOne<LinkRow>(`SELECT id, user_id, event_id, label, gate, revoked_at, last_used_at, created_at FROM ticket_checkin_links WHERE id = $1 AND user_id = $2`, [share.entity_id, share.user_id]);
  if (!row || row.revoked_at) return null;
  const event = await getEvent(share.user_id, row.event_id);
  return event ? { dataId: share.user_id, link: toLink(row), event } : null;
}

export interface DoorCounts {
  total: number;
  checked_in: number;
  remaining: number;
  by_type: Array<{ name: string; total: number; checked_in: number }>;
}

export async function doorCounts(dataId: string, eventId: string): Promise<DoorCounts> {
  const rows = await query<{ name: string | null; status: string; n: string }>(
    `SELECT tt.name, t.status, COUNT(*) AS n FROM event_tickets t LEFT JOIN ticket_types tt ON tt.id = t.ticket_type_id AND tt.user_id = t.user_id
      WHERE t.user_id = $1 AND t.event_id = $2 AND t.status IN ('valid', 'checked_in') GROUP BY tt.name, t.status`,
    [dataId, eventId]
  );
  const byType = new Map<string, { name: string; total: number; checked_in: number }>();
  let total = 0;
  let checked = 0;
  for (const r of rows) {
    const name = r.name ?? "Ticket";
    const n = Number(r.n);
    const cur = byType.get(name) ?? { name, total: 0, checked_in: 0 };
    cur.total += n;
    total += n;
    if (r.status === "checked_in") {
      cur.checked_in += n;
      checked += n;
    }
    byType.set(name, cur);
  }
  return { total, checked_in: checked, remaining: total - checked, by_type: [...byType.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}

export interface DoorTicket {
  id: string;
  code: string;
  holder_name: string;
  ticket_type: string | null;
  status: string;
  checked_in_at: string | null;
  checked_in_gate: string | null;
}

export interface ScanOutcome {
  result: ScanResult;
  message: string;
  ticket: DoorTicket | null;
  /** True when this was a replay of an already-processed offline scan. */
  replay?: boolean;
}

/** Door staff see names and ticket types — never emails or answers. */
function doorTicket(t: ReturnType<typeof toTicketDTO>): DoorTicket {
  return { id: t.id, code: formatTicketCode(t.code), holder_name: t.holder_name, ticket_type: t.ticket_type_name, status: t.status, checked_in_at: t.checked_in_at, checked_in_gate: t.checked_in_gate };
}

const MESSAGES: Record<ScanResult, string> = {
  ok: "Admitted",
  duplicate: "Already checked in",
  invalid: "Not a valid ticket",
  refunded: "Ticket refunded or cancelled",
  void: "Ticket is void",
  wrong_event: "Ticket is for a different event",
  undone: "Check-in undone",
};

async function record(ctx: DoorContext, ticketId: string | null, result: ScanResult, code: string | null, input: ScanInput, gate: string | null): Promise<boolean> {
  if (!input.client_scan_id) {
    await query(`INSERT INTO ticket_checkins (id, user_id, event_id, ticket_id, link_id, gate, result, code, scanned_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [randomUUID(), ctx.dataId, ctx.event.id, ticketId, ctx.link.id, gate, result, code, input.scanned_at ?? new Date().toISOString()]);
    return true;
  }
  const rows = await query<{ id: string }>(
    `INSERT INTO ticket_checkins (id, user_id, event_id, ticket_id, link_id, gate, result, code, client_scan_id, scanned_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (link_id, client_scan_id) DO NOTHING RETURNING id`,
    [randomUUID(), ctx.dataId, ctx.event.id, ticketId, ctx.link.id, gate, result, code, input.client_scan_id, input.scanned_at ?? new Date().toISOString()]
  );
  return rows.length > 0;
}

/** Process one scan (camera payload or typed code). */
export async function scanTicket(ctx: DoorContext, input: ScanInput): Promise<ScanOutcome> {
  const gate = input.gate?.trim() || ctx.link.gate;
  // Offline replay: the same client scan id was already processed — report the stored outcome, do not re-run it.
  if (input.client_scan_id) {
    const prior = await queryOne<{ result: ScanResult; ticket_id: string | null }>(`SELECT result, ticket_id FROM ticket_checkins WHERE link_id = $1 AND client_scan_id = $2`, [ctx.link.id, input.client_scan_id]);
    if (prior) {
      const t = prior.ticket_id ? await queryOne<Parameters<typeof toTicketDTO>[0]>(`SELECT ${TICKET_COLS} FROM ${TICKET_FROM} WHERE t.id = $1 AND t.user_id = $2`, [prior.ticket_id, ctx.dataId]) : null;
      return { result: prior.result, message: MESSAGES[prior.result], ticket: t ? doorTicket(toTicketDTO(t)) : null, replay: true };
    }
  }
  const parsed = parseScan(input.code);
  if (parsed.kind === "forged" || parsed.kind === "malformed") {
    await record(ctx, null, "invalid", null, input, gate);
    return { result: "invalid", message: parsed.kind === "forged" ? "QR code signature does not match — not issued by us" : MESSAGES.invalid, ticket: null };
  }
  const row = await queryOne<Parameters<typeof toTicketDTO>[0] & { order_status: string | null }>(
    `SELECT ${TICKET_COLS}, o.status AS order_status FROM ${TICKET_FROM} LEFT JOIN orders o ON o.id = t.order_id AND o.user_id = t.user_id WHERE t.code = $1 AND t.user_id = $2`,
    [parsed.code, ctx.dataId]
  );
  if (!row) {
    await record(ctx, null, "invalid", parsed.code, input, gate);
    return { result: "invalid", message: MESSAGES.invalid, ticket: null };
  }
  const t = toTicketDTO(row);
  let result: ScanResult;
  if (t.event_id !== ctx.event.id) result = "wrong_event";
  else if (t.status === "transferred") result = "invalid";
  else if (t.status === "refunded" || row.order_status === "refunded" || row.order_status === "cancelled") result = "refunded";
  else if (t.status === "void") result = "void";
  else if (ctx.event.status === "cancelled") result = "refunded";
  else {
    const at = input.scanned_at && new Date(input.scanned_at).getTime() <= Date.now() + 60_000 ? input.scanned_at : new Date().toISOString();
    const moved = await withRetry(() =>
      query<{ id: string }>(`UPDATE event_tickets SET status = 'checked_in', checked_in_at = $3, checked_in_gate = $4, checked_in_link_id = $5, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'valid' RETURNING id`, [t.id, ctx.dataId, at, gate, ctx.link.id])
    );
    result = moved.length > 0 ? "ok" : "duplicate";
  }
  const fresh = result === "ok" || result === "duplicate" ? await queryOne<Parameters<typeof toTicketDTO>[0]>(`SELECT ${TICKET_COLS} FROM ${TICKET_FROM} WHERE t.id = $1 AND t.user_id = $2`, [t.id, ctx.dataId]) : row;
  const out = toTicketDTO(fresh ?? row);
  const inserted = await record(ctx, t.id, result, t.code, input, gate);
  void query(`UPDATE ticket_checkin_links SET last_used_at = NOW() WHERE id = $1`, [ctx.link.id]).catch(() => undefined);
  if (result === "ok") void emitEvent(ctx.dataId, { type: "ticket.checked_in", entity: "event_ticket", entityId: t.id, data: { event_id: ctx.event.id, ticket_type_id: t.ticket_type_id, gate, link_id: ctx.link.id, contact_id: t.contact_id, method: parsed.kind } });
  const message = result === "duplicate" && out.checked_in_at ? `Already checked in at ${new Date(out.checked_in_at).toISOString().slice(11, 16)} UTC${out.checked_in_gate ? ` (${out.checked_in_gate})` : ""}` : MESSAGES[result];
  // A concurrent replay of the same client scan lost the insert race; its stored outcome is the truth.
  if (!inserted && input.client_scan_id) return { result, message, ticket: doorTicket(out), replay: true };
  return { result, message, ticket: result === "wrong_event" ? null : doorTicket(out) };
}

/** Manual search at the door: name, email or code within the link's event. */
export async function searchDoor(ctx: DoorContext, q: string, limit = 20): Promise<DoorTicket[]> {
  const raw = q.trim();
  if (raw.length < 2) return [];
  const like = `%${raw.toLowerCase().replace(/[%_\\]/g, "\\$&").slice(0, 100)}%`;
  // Codes are alphanumeric; anything else is stripped so LIKE wildcards never reach the pattern ("~" matches nothing).
  const code = raw.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 20) || "~";
  const rows = await query<Parameters<typeof toTicketDTO>[0]>(
    `SELECT ${TICKET_COLS} FROM ${TICKET_FROM} WHERE t.user_id = $1 AND t.event_id = $2 AND t.status IN ('valid', 'checked_in')
       AND (lower(t.holder_name) LIKE $3 OR lower(t.holder_email) LIKE $3 OR t.code LIKE $4 || '%') ORDER BY t.holder_name ASC LIMIT $5`,
    [ctx.dataId, ctx.event.id, like, code, Math.min(Math.max(limit, 1), 50)]
  );
  return rows.map((r) => doorTicket(toTicketDTO(r)));
}
