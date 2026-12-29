import { randomBytes, randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { emailText } from "@/lib/i18n/email";
import type { Locale } from "@/lib/i18n";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import { guestTicketMailAllowed } from "./mail-limits";
import { ticketCountLine, ticketMail, ticketMoney, ticketWhen, ticketWhere } from "./messages";
import { appOrigin, issueShareToken, resolveShareToken, revokeShareTokens } from "@/lib/share-tokens";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { attendeeTag, formatTicketCode, makeTicketCode, type EventDTO, type TicketDTO, type TicketStatus } from "./pure";
import { releaseSeat } from "./holds";
import { getEvent, TicketingError } from "./store";

/**
 * Tickets (one row per seat). Issued idempotently from the order's lines once
 * it is paid; each holder gets a `ticket` share link, the buyer a
 * `ticket_order` link covering every seat. A transfer closes the row
 * (status transferred) and issues the seat again under a fresh code, so the
 * old QR stops working at the door.
 */

interface TicketRow {
  id: string;
  user_id: string;
  event_id: string;
  ticket_type_id: string;
  ticket_type_name?: string | null;
  order_id: string;
  line_id: string;
  seat_no: number;
  code: string;
  holder_name: string;
  holder_email: string;
  answers: string | null;
  contact_id: string | null;
  status: string;
  price_minor: string | number;
  currency: string;
  refunded_minor: string | number;
  checked_in_at: string | Date | null;
  checked_in_gate: string | null;
  transfer_count: number;
  created_at: string | Date;
}

export const TICKET_COLS = "t.id, t.user_id, t.event_id, t.ticket_type_id, tt.name AS ticket_type_name, t.order_id, t.line_id, t.seat_no, t.code, t.holder_name, t.holder_email, t.answers, t.contact_id, t.status, t.price_minor, t.currency, t.refunded_minor, t.checked_in_at, t.checked_in_gate, t.transfer_count, t.created_at";
export const TICKET_FROM = "event_tickets t LEFT JOIN ticket_types tt ON tt.id = t.ticket_type_id AND tt.user_id = t.user_id";

function parseAnswers(raw: string | null): Record<string, string | boolean> {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: Record<string, string | boolean> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (typeof x === "string" || typeof x === "boolean") out[k] = x;
    return out;
  } catch {
    return {};
  }
}

export function toTicketDTO(r: TicketRow): TicketDTO {
  return {
    id: r.id,
    event_id: r.event_id,
    ticket_type_id: r.ticket_type_id,
    ticket_type_name: r.ticket_type_name ?? null,
    order_id: r.order_id,
    seat_no: Number(r.seat_no),
    code: r.code,
    holder_name: r.holder_name,
    holder_email: r.holder_email,
    answers: parseAnswers(r.answers),
    contact_id: r.contact_id,
    status: r.status as TicketStatus,
    price_minor: Number(r.price_minor),
    currency: r.currency,
    refunded_minor: Number(r.refunded_minor ?? 0),
    checked_in_at: r.checked_in_at ? new Date(r.checked_in_at).toISOString() : null,
    checked_in_gate: r.checked_in_gate,
    transfer_count: Number(r.transfer_count ?? 0),
    created_at: new Date(r.created_at).toISOString(),
  };
}

export async function getTicket(dataId: string, id: string): Promise<TicketDTO | null> {
  const r = await queryOne<TicketRow>(`SELECT ${TICKET_COLS} FROM ${TICKET_FROM} WHERE t.id = $1 AND t.user_id = $2`, [id, dataId]);
  return r ? toTicketDTO(r) : null;
}

export async function getTicketByCode(dataId: string, code: string): Promise<TicketDTO | null> {
  const r = await queryOne<TicketRow>(`SELECT ${TICKET_COLS} FROM ${TICKET_FROM} WHERE t.code = $1 AND t.user_id = $2`, [code, dataId]);
  return r ? toTicketDTO(r) : null;
}

export async function listOrderTickets(dataId: string, orderId: string, opts: { includeClosed?: boolean } = {}): Promise<TicketDTO[]> {
  const rows = await query<TicketRow>(
    `SELECT ${TICKET_COLS} FROM ${TICKET_FROM} WHERE t.user_id = $1 AND t.order_id = $2${opts.includeClosed ? "" : " AND t.status <> 'transferred'"} ORDER BY t.line_id, t.seat_no, t.transfer_count`,
    [dataId, orderId]
  );
  return rows.map(toTicketDTO);
}

export interface ListAttendeesOpts {
  status?: TicketStatus | null;
  q?: string | null;
  ticketTypeId?: string | null;
  limit?: number;
  cursor?: Cursor | null;
}

/** Attendees of an event (transferred rows hidden unless asked for by status). */
export async function listAttendees(dataId: string, eventId: string, opts: ListAttendeesOpts = {}): Promise<TicketDTO[]> {
  const params: unknown[] = [dataId, eventId];
  let sql = `SELECT ${TICKET_COLS} FROM ${TICKET_FROM} WHERE t.user_id = $1 AND t.event_id = $2`;
  if (opts.status) {
    params.push(opts.status);
    sql += ` AND t.status = $${params.length}`;
  } else sql += ` AND t.status <> 'transferred'`;
  if (opts.ticketTypeId) {
    params.push(opts.ticketTypeId);
    sql += ` AND t.ticket_type_id = $${params.length}`;
  }
  if (opts.q?.trim()) {
    const raw = opts.q.trim();
    params.push(`%${raw.toLowerCase().replace(/[%_\\]/g, "\\$&").slice(0, 100)}%`);
    const like = `$${params.length}`;
    params.push(raw.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 20) || "~");
    sql += ` AND (lower(t.holder_name) LIKE ${like} OR lower(t.holder_email) LIKE ${like} OR t.code LIKE $${params.length} || '%')`;
  }
  sql += keysetClause(opts.cursor, params, { alias: "t." });
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 5000));
  sql += ` ORDER BY ${keysetOrder("t.")} LIMIT $${params.length}`;
  return (await query<TicketRow>(sql, params)).map(toTicketDTO);
}

/* ── links ──────────────────────────────────────────────────────────────── */

function linkTtlDays(e: Pick<EventDTO, "ends_at">): number {
  const days = Math.ceil((new Date(e.ends_at).getTime() - Date.now()) / 86_400_000) + 30;
  return Math.min(Math.max(days, 30), 800);
}

export async function issueTicketLink(dataId: string, event: EventDTO, ticket: Pick<TicketDTO, "id" | "holder_email">): Promise<{ token: string; url: string }> {
  const s = await issueShareToken(dataId, "ticket", ticket.id, linkTtlDays(event), { recipient: ticket.holder_email });
  return { token: s.token, url: `${appOrigin()}/tickets/${s.token}` };
}

export async function issueOrderTicketsLink(dataId: string, event: EventDTO, orderId: string, buyerEmail: string): Promise<{ token: string; url: string }> {
  const s = await issueShareToken(dataId, "ticket_order", orderId, linkTtlDays(event), { recipient: buyerEmail });
  return { token: s.token, url: `${appOrigin()}/tickets/${s.token}` };
}

export interface TicketAccess {
  dataId: string;
  kind: "ticket" | "ticket_order";
  event: EventDTO;
  tickets: TicketDTO[];
  orderId: string;
  /** Buyer view only: the order status (tickets appear once it is paid). */
  orderStatus: string | null;
}

/** Resolve a /tickets/<token> link: a single seat, or every live seat of the buyer's order. */
export async function resolveTicketAccess(token: string): Promise<TicketAccess | null> {
  const single = await resolveShareToken("ticket", token);
  if (single) {
    const t = await getTicket(single.user_id, single.entity_id);
    if (!t) return null;
    const event = await getEvent(single.user_id, t.event_id);
    return event ? { dataId: single.user_id, kind: "ticket", event, tickets: [t], orderId: t.order_id, orderStatus: null } : null;
  }
  const order = await resolveShareToken("ticket_order", token);
  if (!order) return null;
  const [tickets, line, o] = await Promise.all([
    listOrderTickets(order.user_id, order.entity_id, { includeClosed: true }),
    queryOne<{ event_id: string }>(`SELECT event_id FROM ticket_order_lines WHERE user_id = $1 AND order_id = $2 LIMIT 1`, [order.user_id, order.entity_id]),
    queryOne<{ status: string }>(`SELECT status FROM orders WHERE id = $1 AND user_id = $2`, [order.entity_id, order.user_id]),
  ]);
  const eventId = tickets[0]?.event_id ?? line?.event_id;
  if (!eventId) return null;
  const event = await getEvent(order.user_id, eventId);
  // A transferred seat belongs to its new holder: the buyer sees their own closed row ("transferred", no QR),
  // never the re-issued ticket's code or email, and cannot transfer it back.
  const held = tickets.filter((t) => t.transfer_count === 0);
  return event ? { dataId: order.user_id, kind: "ticket_order", event, tickets: held, orderId: order.entity_id, orderStatus: o?.status ?? null } : null;
}

/* ── issuance ───────────────────────────────────────────────────────────── */

interface LineRow {
  id: string;
  event_id: string;
  ticket_type_id: string;
  name: string;
  qty: number;
  unit_minor: string | number;
  currency: string;
  attendees: string;
}

function parseAttendees(raw: string): Array<{ name: string; email: string; answers?: Record<string, string | boolean> }> {
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? (v as Array<{ name: string; email: string; answers?: Record<string, string | boolean> }>) : [];
  } catch {
    return [];
  }
}

async function contactIdForEmail(dataId: string, email: string): Promise<string | null> {
  const r = await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND lower(email) = $2 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1`, [dataId, email.toLowerCase()]).catch(() => null);
  return r?.id ?? null;
}

/** Tag a contact with `event:<slug>` (attendee audiences for marketing are built from this tag + consent). */
export async function tagContact(dataId: string, contactId: string, tag: string): Promise<void> {
  const r = await queryOne<{ tags: string | null }>(`SELECT tags FROM crm_contacts WHERE id = $1 AND user_id = $2`, [contactId, dataId]).catch(() => null);
  if (!r) return;
  let tags: string[] = [];
  try {
    const v: unknown = JSON.parse(r.tags ?? "[]");
    if (Array.isArray(v)) tags = v.filter((x): x is string => typeof x === "string");
  } catch {
    tags = [];
  }
  if (tags.includes(tag)) return;
  tags.push(tag);
  await query(`UPDATE crm_contacts SET tags = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [contactId, dataId, JSON.stringify(tags.slice(-100))]).catch(() => undefined);
}

function isUniqueViolation(err: unknown, index?: string): boolean {
  const cause = err && typeof err === "object" && "cause" in err ? (err as { cause?: { code?: unknown; constraint?: unknown } }).cause : (err as { code?: unknown; constraint?: unknown } | null);
  if (!cause || String(cause.code ?? "") !== "23505") return false;
  return index ? String(cause.constraint ?? "").includes(index) || !cause.constraint : true;
}

/** Insert one ticket row; regenerates the code on the (astronomically rare) code collision. Returns null when the seat already exists. */
async function insertTicket(dataId: string, t: { event_id: string; ticket_type_id: string; order_id: string; line_id: string; seat_no: number; holder_name: string; holder_email: string; answers: Record<string, string | boolean> | undefined; contact_id: string | null; price_minor: number; currency: string; transfer_count: number }): Promise<string | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const id = randomUUID();
    const code = makeTicketCode(randomBytes(10));
    try {
      const rows = await query<{ id: string }>(
        `INSERT INTO event_tickets (id, user_id, event_id, ticket_type_id, order_id, line_id, seat_no, code, holder_name, holder_email, answers, contact_id, status, price_minor, currency, refunded_minor, transfer_count)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'valid',$13,$14,0,$15)
         ON CONFLICT (line_id, seat_no, transfer_count) DO NOTHING RETURNING id`,
        [id, dataId, t.event_id, t.ticket_type_id, t.order_id, t.line_id, t.seat_no, code, t.holder_name.slice(0, 200), t.holder_email.toLowerCase(), t.answers ? JSON.stringify(t.answers) : null, t.contact_id, t.price_minor, t.currency, t.transfer_count]
      );
      return rows[0]?.id ?? null;
    } catch (err) {
      if (isUniqueViolation(err, "code") && attempt < 4) continue;
      throw err;
    }
  }
  return null;
}

/**
 * Issue every seat of a paid order (idempotent per line/seat), tag holder
 * contacts, email each holder their link and the buyer the whole order.
 */
export async function issueTicketsForOrder(dataId: string, orderId: string, opts: { notify?: boolean } = {}): Promise<TicketDTO[]> {
  const lines = await query<LineRow>(`SELECT id, event_id, ticket_type_id, name, qty, unit_minor, currency, attendees FROM ticket_order_lines WHERE user_id = $1 AND order_id = $2 ORDER BY created_at, id`, [dataId, orderId]);
  if (lines.length === 0) return [];
  const event = await getEvent(dataId, lines[0].event_id);
  if (!event) throw new TicketingError("not_found", "Event not found", 404);
  const order = await queryOne<{ customer_name: string; customer_email: string; contact_id: string | null; number: string; total_minor: string | number; currency: string }>(
    `SELECT customer_name, customer_email, contact_id, number, total_minor, currency FROM orders WHERE id = $1 AND user_id = $2`,
    [orderId, dataId]
  );
  const created: string[] = [];
  for (const l of lines) {
    const people = parseAttendees(l.attendees);
    for (let seat = 0; seat < Number(l.qty); seat++) {
      const p = people[seat] ?? { name: order?.customer_name ?? "Guest", email: order?.customer_email ?? "" };
      const email = (p.email || order?.customer_email || "").toLowerCase();
      const contactId = email === order?.customer_email?.toLowerCase() ? order?.contact_id ?? (await contactIdForEmail(dataId, email)) : await contactIdForEmail(dataId, email);
      const id = await insertTicket(dataId, { event_id: l.event_id, ticket_type_id: l.ticket_type_id, order_id: orderId, line_id: l.id, seat_no: seat + 1, holder_name: p.name, holder_email: email, answers: p.answers, contact_id: contactId, price_minor: Number(l.unit_minor), currency: l.currency, transfer_count: 0 });
      if (id) {
        created.push(id);
        if (contactId) await tagContact(dataId, contactId, attendeeTag(event.slug));
      }
    }
  }
  const tickets = await listOrderTickets(dataId, orderId);
  for (const t of tickets.filter((x) => created.includes(x.id))) {
    void emitEvent(dataId, { type: "ticket.sold", entity: "event_ticket", entityId: t.id, data: { event_id: event.id, event_slug: event.slug, order_id: orderId, ticket_type_id: t.ticket_type_id, price_minor: t.price_minor, currency: t.currency, holder_email: t.holder_email, contact_id: t.contact_id } });
  }
  if (opts.notify !== false && created.length > 0 && order) await sendTicketEmails(dataId, event, order, tickets.filter((x) => created.includes(x.id)), orderId);
  return tickets;
}

async function orgName(dataId: string, locale: Locale): Promise<string> {
  const org = await queryOne<{ name: string }>(`SELECT name FROM organizations WHERE owner_user_id = $1 ORDER BY created_at ASC LIMIT 1`, [dataId]).catch(() => null);
  return org?.name ?? emailText("email.ticket.organiser", locale);
}

async function sendTicketEmails(dataId: string, event: EventDTO, order: { customer_name: string; customer_email: string; contact_id: string | null; number: string; total_minor: string | number; currency: string }, tickets: TicketDTO[], orderId: string): Promise<void> {
  try {
    const i18n = await getRecipientI18n(dataId, { contactId: order.contact_id, email: order.customer_email });
    const from = event.organiser_name || (await orgName(dataId, i18n.locale));
    const all = await issueOrderTicketsLink(dataId, event, orderId, order.customer_email);
    const lines = tickets.map((t) => `  ${formatTicketCode(t.code)} · ${t.ticket_type_name ?? emailText("email.ticket.type", i18n.locale)} · ${t.holder_name}`).join("\n");
    const mail = ticketMail(i18n, "ticketsBuyer", {
      name: order.customer_name,
      event: event.title,
      when: ticketWhen(i18n, event),
      where: ticketWhere(i18n, event),
      countLine: ticketCountLine(i18n, tickets.length, { number: order.number, amount: ticketMoney(i18n, Number(order.total_minor), order.currency) }),
      lines,
      url: all.url,
      policyLine: event.refund_policy ? emailText("email.ticketsBuyer.policyLine", i18n.locale, { policy: event.refund_policy }) : "",
      from,
    });
    await enqueueNotification(dataId, {
      channel: "email",
      recipient: order.customer_email,
      subject: mail.subject,
      body: mail.body,
      data: { kind: "event_tickets", category: "orders", event_id: event.id, order_id: orderId, url: all.url },
    });
  } catch (err) {
    console.error(`[ticketing] buyer email failed for ${orderId}:`, err);
  }
  // Each other holder gets their own link (the buyer already has every seat).
  const byHolder = new Map<string, TicketDTO[]>();
  for (const t of tickets) if (t.holder_email && t.holder_email !== order.customer_email.toLowerCase()) byHolder.set(t.holder_email, [...(byHolder.get(t.holder_email) ?? []), t]);
  for (const [email, list] of byHolder) {
    try {
      // These addresses were typed by the buyer. Over the limit only this email is left out: the buyer has every ticket.
      if (!(await guestTicketMailAllowed(dataId, email))) continue;
      const i18n = await getRecipientI18n(dataId, { email });
      const links: string[] = [];
      for (const t of list) links.push(`  ${t.ticket_type_name ?? emailText("email.ticket.type", i18n.locale)}: ${(await issueTicketLink(dataId, event, t)).url}`);
      const mail = ticketMail(i18n, "ticketHolder", { name: list[0].holder_name, buyer: order.customer_name, event: event.title, when: ticketWhen(i18n, event), where: ticketWhere(i18n, event), links: links.join("\n"), from: event.organiser_name || (await orgName(dataId, i18n.locale)) });
      await enqueueNotification(dataId, {
        channel: "email",
        recipient: email,
        subject: mail.subject,
        body: mail.body,
        data: { kind: "event_ticket", category: "orders", event_id: event.id, order_id: orderId },
      });
    } catch (err) {
      console.error(`[ticketing] holder email failed for ${orderId}:`, err);
    }
  }
}

/* ── transfer ───────────────────────────────────────────────────────────── */

/**
 * Hand a ticket to someone else (until the event starts). The old row becomes
 * `transferred`, its links are revoked, and the seat is issued again to the
 * new holder with a fresh code and link (emailed).
 */
export async function transferTicket(dataId: string, ticketId: string, to: { name: string; email: string }, actor: "holder" | "staff" = "holder"): Promise<{ ticket: TicketDTO; url: string }> {
  const t = await getTicket(dataId, ticketId);
  if (!t) throw new TicketingError("not_found", "Ticket not found", 404);
  const event = await getEvent(dataId, t.event_id);
  if (!event) throw new TicketingError("not_found", "Event not found", 404);
  if (t.status !== "valid") throw new TicketingError("not_transferable", `A ${t.status.replace("_", " ")} ticket cannot be transferred`, 409);
  if (event.status !== "published" || new Date(event.starts_at).getTime() <= Date.now()) throw new TicketingError("not_transferable", "Tickets can only be transferred before the event starts", 409);
  if (t.transfer_count >= 5 && actor === "holder") throw new TicketingError("too_many_transfers", "This ticket has been transferred too many times; contact the organiser", 409);
  // Before the old ticket is closed: a refused transfer must leave the holder's ticket as it was.
  if (actor === "holder" && !(await guestTicketMailAllowed(dataId, to.email))) throw new TicketingError("rate_limited", "Too many tickets were sent to this email address. Please try again in an hour.", 429);
  const closed = await withRetry(() => query<{ id: string }>(`UPDATE event_tickets SET status = 'transferred', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'valid' RETURNING id`, [ticketId, dataId]));
  if (closed.length === 0) throw new TicketingError("not_transferable", "The ticket changed; reload and try again", 409);
  const row = await queryOne<{ line_id: string; answers: string | null }>(`SELECT line_id, answers FROM event_tickets WHERE id = $1 AND user_id = $2`, [ticketId, dataId]);
  const email = to.email.trim().toLowerCase();
  const contactId = await contactIdForEmail(dataId, email);
  const newId = await insertTicket(dataId, { event_id: t.event_id, ticket_type_id: t.ticket_type_id, order_id: t.order_id, line_id: row?.line_id ?? "", seat_no: t.seat_no, holder_name: to.name, holder_email: email, answers: parseAnswers(row?.answers ?? null), contact_id: contactId, price_minor: t.price_minor, currency: t.currency, transfer_count: t.transfer_count + 1 });
  if (!newId) throw new Error("Transfer could not issue the new ticket");
  await revokeShareTokens("ticket", ticketId).catch(() => undefined);
  await query(`INSERT INTO ticket_transfers (id, user_id, ticket_id, event_id, from_name, from_email, to_name, to_email) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [randomUUID(), dataId, newId, t.event_id, t.holder_name, t.holder_email, to.name, email]);
  if (contactId) await tagContact(dataId, contactId, attendeeTag(event.slug));
  const fresh = (await getTicket(dataId, newId)) as TicketDTO;
  const link = await issueTicketLink(dataId, event, fresh);
  const toI18n = await getRecipientI18n(dataId, { contactId, email });
  const sent = ticketMail(toI18n, "ticketTransfer", { name: to.name, sender: t.holder_name, type: t.ticket_type_name ?? emailText("email.ticket.typeInline", toI18n.locale), event: event.title, when: ticketWhen(toI18n, event), where: ticketWhere(toI18n, event), url: link.url, from: event.organiser_name || (await orgName(dataId, toI18n.locale)) });
  await enqueueNotification(dataId, {
    channel: "email",
    recipient: email,
    subject: sent.subject,
    body: sent.body,
    data: { kind: "event_ticket_transfer", category: "orders", event_id: event.id, ticket_id: newId },
  }).catch((err) => console.error("[ticketing] transfer email failed:", err));
  // The "you passed it on" note is a courtesy: left out when that inbox already had enough.
  if (actor === "holder" && !(await guestTicketMailAllowed(dataId, t.holder_email))) return { ticket: fresh, url: link.url };
  const fromI18n = await getRecipientI18n(dataId, { email: t.holder_email });
  const gone = ticketMail(fromI18n, "ticketTransferred", { name: t.holder_name, type: t.ticket_type_name ?? emailText("email.ticket.typeInline", fromI18n.locale), event: event.title, recipient: to.name, from: event.organiser_name || (await orgName(dataId, fromI18n.locale)) });
  await enqueueNotification(dataId, {
    channel: "email",
    recipient: t.holder_email,
    subject: gone.subject,
    body: gone.body,
    data: { kind: "event_ticket_transferred", category: "orders", event_id: event.id, ticket_id: ticketId },
  }).catch(() => undefined);
  return { ticket: fresh, url: link.url };
}

/* ── per-ticket refund / void ───────────────────────────────────────────── */

/** Share of the order total a ticket represents (discounts and tax spread pro rata). */
export async function ticketRefundAmount(dataId: string, t: TicketDTO): Promise<number> {
  const o = await queryOne<{ total_minor: string | number }>(`SELECT total_minor FROM orders WHERE id = $1 AND user_id = $2`, [t.order_id, dataId]);
  const lines = await query<{ qty: number; unit_minor: string | number }>(`SELECT qty, unit_minor FROM ticket_order_lines WHERE user_id = $1 AND order_id = $2`, [dataId, t.order_id]);
  const gross = lines.reduce((s, l) => s + Number(l.qty) * Number(l.unit_minor), 0);
  if (!o || gross <= 0) return 0;
  // Rounded shares can add up to a cent or two more than the order: never ask for more than is left to refund.
  const left = await queryOne<{ n: string | null }>(
    `SELECT SUM(p.amount_minor - COALESCE(p.refunded_minor, 0)) AS n FROM invoice_payments p JOIN orders o ON o.invoice_id = p.invoice_id WHERE o.id = $1 AND o.user_id = $2 AND p.status = 'succeeded'`,
    [t.order_id, dataId]
  );
  const share = Math.max(0, Math.round((Number(o.total_minor) * t.price_minor) / gross) - t.refunded_minor);
  return left?.n === null || left?.n === undefined ? share : Math.max(0, Math.min(share, Number(left.n)));
}

/**
 * Refund one seat through the order's existing refund path (provider refund +
 * credit note) and give the seat back to sale.
 */
export async function refundTicket(dataId: string, ticketId: string, opts: { reason?: string | null; actorId?: string | null } = {}): Promise<{ ticket: TicketDTO; refunded_minor: number }> {
  const t = await getTicket(dataId, ticketId);
  if (!t) throw new TicketingError("not_found", "Ticket not found", 404);
  if (t.status !== "valid" && t.status !== "checked_in") throw new TicketingError("not_refundable", `A ${t.status.replace("_", " ")} ticket cannot be refunded`, 409);
  const amount = await ticketRefundAmount(dataId, t);
  // Claim the seat before any money moves: two staff refunding it at once must not pay it back twice.
  const claimed = await withRetry(() => query<{ id: string }>(`UPDATE event_tickets SET status = 'refunded', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = $3 RETURNING id`, [ticketId, dataId, t.status]));
  if (claimed.length === 0) throw new TicketingError("conflict", "The ticket changed; reload and try again", 409);
  let refunded = 0;
  try {
    const { getOrder, refundOrder } = await import("@/lib/storefront/orders");
    const order = await getOrder(dataId, t.order_id);
    if (amount > 0 && order?.invoice_id && (order.status === "paid" || order.status === "fulfilled")) {
      refunded = await refundOrder(dataId, order, { amount_minor: amount, reason: opts.reason ?? `Ticket ${formatTicketCode(t.code)} refunded`, keepTickets: true });
    }
  } catch (err) {
    await query(`UPDATE event_tickets SET status = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'refunded'`, [ticketId, dataId, t.status]).catch((e) => console.error("[ticketing] refund claim release failed:", e));
    throw err;
  }
  const to: TicketStatus = refunded > 0 || amount === 0 ? "refunded" : "void";
  await withRetry(() => query(`UPDATE event_tickets SET status = $3, refunded_minor = refunded_minor + $4, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [ticketId, dataId, to, refunded]));
  await releaseSeat(dataId, t.event_id, t.ticket_type_id);
  await revokeShareTokens("ticket", ticketId).catch(() => undefined);
  return { ticket: (await getTicket(dataId, ticketId)) as TicketDTO, refunded_minor: refunded };
}

/** Undo an accidental check-in (staff only). */
export async function undoCheckIn(dataId: string, ticketId: string): Promise<TicketDTO> {
  const rows = await withRetry(() => query<{ id: string; event_id: string }>(`UPDATE event_tickets SET status = 'valid', checked_in_at = NULL, checked_in_gate = NULL, checked_in_link_id = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'checked_in' RETURNING id, event_id`, [ticketId, dataId]));
  if (rows.length === 0) throw new TicketingError("not_checked_in", "That ticket is not checked in", 409);
  await query(`INSERT INTO ticket_checkins (id, user_id, event_id, ticket_id, result) VALUES ($1, $2, $3, $4, 'undone')`, [randomUUID(), dataId, rows[0].event_id, ticketId]).catch(() => undefined);
  return (await getTicket(dataId, ticketId)) as TicketDTO;
}

/** Resend a holder's ticket link (staff action). */
export async function resendTicket(dataId: string, ticketId: string): Promise<string> {
  const t = await getTicket(dataId, ticketId);
  if (!t || (t.status !== "valid" && t.status !== "checked_in")) throw new TicketingError("not_found", "Ticket not found", 404);
  const event = await getEvent(dataId, t.event_id);
  if (!event) throw new TicketingError("not_found", "Event not found", 404);
  const link = await issueTicketLink(dataId, event, t);
  const i18n = await getRecipientI18n(dataId, { email: t.holder_email });
  const mail = ticketMail(i18n, "ticketResend", { name: t.holder_name, event: event.title, when: ticketWhen(i18n, event), url: link.url });
  await enqueueNotification(dataId, {
    channel: "email",
    recipient: t.holder_email,
    subject: mail.subject,
    body: mail.body,
    data: { kind: "event_ticket", category: "orders", event_id: event.id, ticket_id: t.id },
  });
  return link.url;
}
