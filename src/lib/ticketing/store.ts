import { createHash, randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import {
  AgendaItemSchema,
  DEFAULT_HOLD_MINUTES,
  EVENT_KINDS,
  QuestionSchema,
  slugify,
  type AgendaItem,
  type EventDTO,
  type EventInput,
  type EventPatch,
  type EventStatus,
  type Question,
  type TicketTypeDTO,
  type TicketTypeInput,
  type TicketTypePatch,
} from "./pure";
import { resolveCurrency } from "@/lib/money/workspace-currency";

/** Events + ticket types persistence. Every query is keyed by the org data id. */

export class TicketingError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 400, public readonly detail: Record<string, unknown> = {}) {
    super(message);
    this.name = "TicketingError";
  }
}

const iso = (v: string | Date | null | undefined): string | null => (v ? new Date(v).toISOString() : null);

function parseJsonArray<T>(raw: string | null, item: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } }): T[] {
  if (!raw) return [];
  try {
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const out: T[] = [];
    for (const v of arr) {
      const p = item.safeParse(v);
      if (p.success) out.push(p.data);
    }
    return out;
  } catch {
    return [];
  }
}

export interface EventRow {
  id: string;
  user_id: string;
  slug: string;
  title: string;
  summary: string | null;
  description_md: string | null;
  kind: string;
  cover_url: string | null;
  location_kind: string;
  venue_name: string | null;
  venue_address: string | null;
  map_url: string | null;
  online_url: string | null;
  timezone: string;
  starts_at: string | Date;
  ends_at: string | Date;
  status: string;
  visibility: string;
  capacity: number | null;
  seats_taken: number;
  currency: string;
  organiser_name: string | null;
  organiser_email: string | null;
  organiser_phone: string | null;
  refund_policy: string | null;
  agenda: string | null;
  questions: string | null;
  survey_id: string | null;
  hold_minutes: number | null;
  reminder_sent_at: string | Date | null;
  survey_sent_at: string | Date | null;
  published_at: string | Date | null;
  cancelled_at: string | Date | null;
  cancel_reason: string | null;
  completed_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

export const EVENT_COLS =
  "id, user_id, slug, title, summary, description_md, kind, cover_url, location_kind, venue_name, venue_address, map_url, online_url, timezone, starts_at, ends_at, status, visibility, capacity, seats_taken, currency, organiser_name, organiser_email, organiser_phone, refund_policy, agenda, questions, survey_id, hold_minutes, reminder_sent_at, survey_sent_at, published_at, cancelled_at, cancel_reason, completed_at, created_at, updated_at";

export function toEventDTO(r: EventRow): EventDTO {
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    summary: r.summary,
    description_md: r.description_md,
    kind: (EVENT_KINDS as readonly string[]).includes(r.kind) ? (r.kind as EventDTO["kind"]) : "other",
    cover_url: r.cover_url,
    location_kind: r.location_kind === "online" || r.location_kind === "hybrid" ? r.location_kind : "venue",
    venue_name: r.venue_name,
    venue_address: r.venue_address,
    map_url: r.map_url,
    online_url: r.online_url,
    timezone: r.timezone,
    starts_at: iso(r.starts_at) ?? "",
    ends_at: iso(r.ends_at) ?? "",
    status: r.status as EventStatus,
    visibility: r.visibility === "unlisted" ? "unlisted" : "public",
    capacity: r.capacity === null ? null : Number(r.capacity),
    seats_taken: Number(r.seats_taken ?? 0),
    currency: r.currency,
    organiser_name: r.organiser_name,
    organiser_email: r.organiser_email,
    organiser_phone: r.organiser_phone,
    refund_policy: r.refund_policy,
    agenda: parseJsonArray<AgendaItem>(r.agenda, AgendaItemSchema),
    questions: parseJsonArray<Question>(r.questions, QuestionSchema),
    survey_id: r.survey_id,
    hold_minutes: r.hold_minutes === null ? null : Number(r.hold_minutes),
    published_at: iso(r.published_at),
    cancelled_at: iso(r.cancelled_at),
    cancel_reason: r.cancel_reason,
    completed_at: iso(r.completed_at),
    created_at: iso(r.created_at) ?? "",
    updated_at: iso(r.updated_at) ?? "",
  };
}

export function holdMinutes(e: Pick<EventDTO, "hold_minutes">): number {
  return e.hold_minutes ?? DEFAULT_HOLD_MINUTES;
}

export function eventRemaining(e: Pick<EventDTO, "capacity" | "seats_taken">): number | null {
  return e.capacity === null ? null : Math.max(0, e.capacity - e.seats_taken);
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/* ── events: reads ──────────────────────────────────────────────────────── */

export interface ListEventsOpts {
  status?: EventStatus | null;
  q?: string | null;
  upcoming?: boolean;
  limit?: number;
  cursor?: Cursor | null;
}

export async function listEvents(dataId: string, opts: ListEventsOpts = {}): Promise<EventDTO[]> {
  if (!(await tableExists("ticketed_events"))) return [];
  const params: unknown[] = [dataId];
  let sql = `SELECT ${EVENT_COLS} FROM ticketed_events WHERE user_id = $1`;
  if (opts.status) {
    params.push(opts.status);
    sql += ` AND status = $${params.length}`;
  }
  if (opts.upcoming) sql += ` AND ends_at >= NOW()`;
  if (opts.q?.trim()) {
    params.push(`%${opts.q.trim().toLowerCase().replace(/[%_\\]/g, "\\$&").slice(0, 100)}%`);
    sql += ` AND (lower(title) LIKE $${params.length} OR lower(slug) LIKE $${params.length})`;
  }
  sql += keysetClause(opts.cursor, params);
  params.push(Math.min(Math.max(opts.limit ?? 50, 1), 500));
  sql += ` ORDER BY ${keysetOrder()} LIMIT $${params.length}`;
  return (await query<EventRow>(sql, params)).map(toEventDTO);
}

export async function getEvent(dataId: string, id: string): Promise<EventDTO | null> {
  const r = await queryOne<EventRow>(`SELECT ${EVENT_COLS} FROM ticketed_events WHERE id = $1 AND user_id = $2`, [id, dataId]);
  return r ? toEventDTO(r) : null;
}

export async function getEventBySlug(dataId: string, slug: string): Promise<EventDTO | null> {
  if (!/^[a-z0-9-]{1,64}$/.test(slug)) return null;
  const r = await queryOne<EventRow>(`SELECT ${EVENT_COLS} FROM ticketed_events WHERE user_id = $1 AND slug = $2`, [dataId, slug]);
  return r ? toEventDTO(r) : null;
}

/** Public upcoming list for /events/<org>: published, public, not yet ended. */
export async function listPublicEvents(dataId: string, limit = 50): Promise<EventDTO[]> {
  if (!(await tableExists("ticketed_events"))) return [];
  const rows = await query<EventRow>(
    `SELECT ${EVENT_COLS} FROM ticketed_events WHERE user_id = $1 AND status = 'published' AND visibility = 'public' AND ends_at >= NOW() ORDER BY starts_at ASC LIMIT $2`,
    [dataId, Math.min(Math.max(limit, 1), 200)]
  );
  return rows.map(toEventDTO);
}

export async function resolveOrgBySlug(slug: string): Promise<{ dataId: string; name: string; slug: string } | null> {
  if (!slug || slug.length > 80 || !/^[a-z0-9][a-z0-9-]*$/i.test(slug)) return null;
  const r = await queryOne<{ owner_user_id: string; name: string; slug: string }>(`SELECT owner_user_id, name, slug FROM organizations WHERE slug = $1`, [slug.toLowerCase()]).catch(() => null);
  return r ? { dataId: r.owner_user_id, name: r.name, slug: r.slug } : null;
}

export async function orgSlugFor(dataId: string): Promise<string | null> {
  const r = await queryOne<{ slug: string }>(`SELECT slug FROM organizations WHERE owner_user_id = $1 ORDER BY created_at ASC LIMIT 1`, [dataId]).catch(() => null);
  return r?.slug ?? null;
}

/* ── events: writes ─────────────────────────────────────────────────────── */

function checkTimes(starts: string, ends: string, tz: string | undefined): void {
  if (new Date(ends).getTime() <= new Date(starts).getTime()) throw new TicketingError("invalid_times", "The event must end after it starts");
  if (tz && !isValidTimeZone(tz)) throw new TicketingError("invalid_timezone", `Unknown time zone ${tz}`);
}

async function uniqueSlug(dataId: string, base: string): Promise<string> {
  const root = base.slice(0, 56).replace(/-+$/g, "") || "event";
  const taken = await query<{ slug: string }>(`SELECT slug FROM ticketed_events WHERE user_id = $1 AND (slug = $2 OR slug LIKE $3)`, [dataId, root, `${root}-%`]);
  const set = new Set(taken.map((t) => t.slug));
  if (!set.has(root)) return root;
  for (let i = 2; i < 1000; i++) if (!set.has(`${root}-${i}`)) return `${root}-${i}`;
  return `${root}-${randomUUID().slice(0, 6)}`;
}

export async function createEvent(dataId: string, input: EventInput, actorId: string | null = null): Promise<EventDTO> {
  checkTimes(input.starts_at, input.ends_at, input.timezone);
  const id = randomUUID();
  const currency = await resolveCurrency(dataId, input.currency);
  const slug = input.slug ? input.slug : await uniqueSlug(dataId, slugify(input.title));
  if (input.slug && (await getEventBySlug(dataId, input.slug))) throw new TicketingError("slug_taken", "Another event already uses that link name", 409);
  try {
    await query(
      `INSERT INTO ticketed_events (id, user_id, slug, title, summary, description_md, kind, cover_url, location_kind, venue_name, venue_address, map_url, online_url, timezone,
         starts_at, ends_at, status, visibility, capacity, seats_taken, currency, organiser_name, organiser_email, organiser_phone, refund_policy, agenda, questions, survey_id, hold_minutes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'draft',$17,$18,0,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28)`,
      [
        id, dataId, slug, input.title, input.summary ?? null, input.description_md ?? null, input.kind ?? "meetup", input.cover_url ?? null, input.location_kind ?? "venue",
        input.venue_name ?? null, input.venue_address ?? null, input.map_url ?? null, input.online_url ?? null, input.timezone ?? "UTC", input.starts_at, input.ends_at,
        input.visibility ?? "public", input.capacity ?? null, currency, input.organiser_name ?? null, input.organiser_email ?? null, input.organiser_phone ?? null,
        input.refund_policy ?? null, JSON.stringify(input.agenda ?? []), JSON.stringify(input.questions ?? []), input.survey_id ?? null, input.hold_minutes ?? null, actorId,
      ]
    );
  } catch (err) {
    const code = err && typeof err === "object" && "cause" in err ? String((err as { cause?: { code?: unknown } }).cause?.code ?? "") : "";
    if (code === "23505") throw new TicketingError("slug_taken", "Another event already uses that link name", 409);
    throw err;
  }
  const e = await getEvent(dataId, id);
  if (!e) throw new Error("Event vanished after insert");
  return e;
}

const PATCHABLE = ["title", "summary", "description_md", "kind", "cover_url", "location_kind", "venue_name", "venue_address", "map_url", "online_url", "timezone", "starts_at", "ends_at", "visibility", "capacity", "currency", "organiser_name", "organiser_email", "organiser_phone", "refund_policy", "survey_id", "hold_minutes"] as const;

export async function updateEvent(dataId: string, id: string, patch: EventPatch): Promise<EventDTO> {
  const cur = await getEvent(dataId, id);
  if (!cur) throw new TicketingError("not_found", "Event not found", 404);
  if (cur.status === "cancelled" || cur.status === "completed") throw new TicketingError("locked", `A ${cur.status} event cannot be edited`, 409);
  if (patch.slug && patch.slug !== cur.slug) {
    if (cur.status !== "draft") throw new TicketingError("slug_locked", "The link name is fixed once the event is published", 409);
    if (await getEventBySlug(dataId, patch.slug)) throw new TicketingError("slug_taken", "Another event already uses that link name", 409);
  }
  if (patch.currency && patch.currency !== cur.currency && cur.seats_taken > 0) throw new TicketingError("currency_locked", "Currency cannot change once tickets are sold", 409);
  checkTimes(patch.starts_at ?? cur.starts_at, patch.ends_at ?? cur.ends_at, patch.timezone);
  const sets: string[] = [];
  const params: unknown[] = [id, dataId];
  const add = (col: string, v: unknown) => {
    params.push(v);
    sets.push(`${col} = $${params.length}`);
  };
  for (const k of PATCHABLE) if (patch[k] !== undefined) add(k, patch[k]);
  if (patch.slug && patch.slug !== cur.slug) add("slug", patch.slug);
  if (patch.agenda) add("agenda", JSON.stringify(patch.agenda));
  if (patch.questions) add("questions", JSON.stringify(patch.questions));
  if (sets.length === 0) return cur;
  sets.push("updated_at = NOW()");
  // Capacity can never drop below seats already held or sold (checked in the same statement).
  const capGuard = patch.capacity !== undefined && patch.capacity !== null ? ` AND seats_taken <= $${params.push(patch.capacity)}` : "";
  const rows = await withRetry(() => query<{ id: string }>(`UPDATE ticketed_events SET ${sets.join(", ")} WHERE id = $1 AND user_id = $2${capGuard} RETURNING id`, params));
  if (rows.length === 0) throw new TicketingError("capacity_below_sold", `Capacity cannot be lower than the ${cur.seats_taken} seats already taken`, 409);
  return (await getEvent(dataId, id)) as EventDTO;
}

/** Drafts with no sales can be deleted outright; anything else is cancelled instead. */
export async function deleteDraftEvent(dataId: string, id: string): Promise<boolean> {
  const cur = await getEvent(dataId, id);
  if (!cur) return false;
  if (cur.status !== "draft" || cur.seats_taken > 0) throw new TicketingError("not_draft", "Only unsold drafts can be deleted; cancel the event instead", 409);
  const sold = await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM event_tickets WHERE user_id = $1 AND event_id = $2`, [dataId, id]);
  if (Number(sold?.n ?? 0) > 0) throw new TicketingError("has_tickets", "This event has tickets; cancel it instead", 409);
  await query(`DELETE FROM ticket_types WHERE user_id = $1 AND event_id = $2`, [dataId, id]);
  await query(`DELETE FROM ticketed_events WHERE id = $1 AND user_id = $2 AND status = 'draft'`, [id, dataId]);
  return true;
}

/* ── ticket types ───────────────────────────────────────────────────────── */

interface TypeRow {
  id: string;
  user_id: string;
  event_id: string;
  name: string;
  description: string | null;
  pricing: string;
  price_minor: string | number;
  min_price_minor: string | number | null;
  currency: string;
  tax_rate_id: string | null;
  quantity: number | null;
  remaining: number | null;
  sales_start: string | Date | null;
  sales_end: string | Date | null;
  min_per_order: number;
  max_per_order: number;
  hidden: boolean;
  access_code_hash: string | null;
  tier_group: string | null;
  tier_rank: number;
  sort: number;
  active: boolean;
  created_at: string | Date;
  sold?: string | number | null;
}

const TYPE_COLS = "id, user_id, event_id, name, description, pricing, price_minor, min_price_minor, currency, tax_rate_id, quantity, remaining, sales_start, sales_end, min_per_order, max_per_order, hidden, access_code_hash, tier_group, tier_rank, sort, active, created_at";

export interface TicketTypeRecord extends TicketTypeDTO {
  access_code_hash: string | null;
}

function toTypeDTO(r: TypeRow): TicketTypeRecord {
  return {
    id: r.id,
    event_id: r.event_id,
    name: r.name,
    description: r.description,
    pricing: r.pricing === "pwyw" ? "pwyw" : "fixed",
    price_minor: Number(r.price_minor),
    min_price_minor: r.min_price_minor === null ? null : Number(r.min_price_minor),
    currency: r.currency,
    tax_rate_id: r.tax_rate_id,
    quantity: r.quantity === null ? null : Number(r.quantity),
    remaining: r.remaining === null ? null : Number(r.remaining),
    sold: Number(r.sold ?? 0),
    sales_start: iso(r.sales_start),
    sales_end: iso(r.sales_end),
    min_per_order: Number(r.min_per_order),
    max_per_order: Number(r.max_per_order),
    hidden: Boolean(r.hidden),
    has_access_code: Boolean(r.access_code_hash),
    tier_group: r.tier_group,
    tier_rank: Number(r.tier_rank),
    sort: Number(r.sort),
    active: Boolean(r.active),
    created_at: iso(r.created_at) ?? "",
    access_code_hash: r.access_code_hash,
  };
}

/** Strip the access-code hash before a type leaves the server. */
export function publicType(t: TicketTypeRecord): TicketTypeDTO {
  const { access_code_hash: _drop, ...rest } = t;
  void _drop;
  return rest;
}

export function accessCodeHash(typeId: string, code: string): string {
  return createHash("sha256").update(`${typeId}:${code.trim().toLowerCase()}`).digest("hex");
}

export async function listTicketTypes(dataId: string, eventId: string): Promise<TicketTypeRecord[]> {
  const rows = await query<TypeRow>(
    `SELECT ${TYPE_COLS.split(", ").map((c) => `tt.${c}`).join(", ")},
       (SELECT COUNT(*) FROM event_tickets et WHERE et.user_id = tt.user_id AND et.ticket_type_id = tt.id AND et.status IN ('valid', 'checked_in')) AS sold
     FROM ticket_types tt WHERE tt.user_id = $1 AND tt.event_id = $2 ORDER BY tt.sort ASC, tt.tier_rank ASC, tt.created_at ASC`,
    [dataId, eventId]
  );
  return rows.map(toTypeDTO);
}

export async function getTicketType(dataId: string, id: string): Promise<TicketTypeRecord | null> {
  const r = await queryOne<TypeRow>(`SELECT ${TYPE_COLS} FROM ticket_types WHERE id = $1 AND user_id = $2`, [id, dataId]);
  return r ? toTypeDTO(r) : null;
}

function checkTypeRules(t: { pricing?: string; price_minor?: number; min_price_minor?: number | null; min_per_order?: number; max_per_order?: number; sales_start?: string | null; sales_end?: string | null }): void {
  if ((t.min_per_order ?? 1) > (t.max_per_order ?? 10)) throw new TicketingError("invalid_limits", "Minimum per order cannot exceed the maximum");
  if (t.sales_start && t.sales_end && new Date(t.sales_end).getTime() <= new Date(t.sales_start).getTime()) throw new TicketingError("invalid_window", "Sales must end after they start");
  if (t.pricing === "pwyw" && t.min_price_minor !== null && t.min_price_minor !== undefined && (t.price_minor ?? 0) < t.min_price_minor) throw new TicketingError("invalid_price", "The suggested amount cannot be below the minimum");
}

export async function createTicketType(dataId: string, eventId: string, input: TicketTypeInput): Promise<TicketTypeRecord> {
  const ev = await getEvent(dataId, eventId);
  if (!ev) throw new TicketingError("not_found", "Event not found", 404);
  if (ev.status === "cancelled" || ev.status === "completed") throw new TicketingError("locked", `A ${ev.status} event cannot take new ticket types`, 409);
  checkTypeRules(input);
  const id = randomUUID();
  const qty = input.quantity ?? null;
  const hash = input.access_code ? accessCodeHash(id, input.access_code) : null;
  await query(
    `INSERT INTO ticket_types (id, user_id, event_id, name, description, pricing, price_minor, min_price_minor, currency, tax_rate_id, quantity, remaining, sales_start, sales_end,
       min_per_order, max_per_order, hidden, access_code_hash, tier_group, tier_rank, sort, active)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
    [
      id, dataId, eventId, input.name, input.description ?? null, input.pricing ?? "fixed", input.price_minor ?? 0, input.min_price_minor ?? null, ev.currency, input.tax_rate_id ?? null,
      qty, input.sales_start ?? null, input.sales_end ?? null, input.min_per_order ?? 1, input.max_per_order ?? 10, input.hidden ?? false, hash, input.tier_group || null,
      input.tier_rank ?? 0, input.sort ?? 0, input.active ?? true,
    ]
  );
  return (await getTicketType(dataId, id)) as TicketTypeRecord;
}

const TYPE_PATCHABLE = ["name", "description", "pricing", "price_minor", "min_price_minor", "tax_rate_id", "sales_start", "sales_end", "min_per_order", "max_per_order", "hidden", "tier_rank", "sort", "active"] as const;

export async function updateTicketType(dataId: string, id: string, patch: TicketTypePatch): Promise<TicketTypeRecord> {
  const cur = await getTicketType(dataId, id);
  if (!cur) throw new TicketingError("not_found", "Ticket type not found", 404);
  checkTypeRules({ ...cur, ...patch });
  const sets: string[] = [];
  const params: unknown[] = [id, dataId];
  const add = (col: string, v: unknown) => {
    params.push(v);
    sets.push(`${col} = $${params.length}`);
  };
  for (const k of TYPE_PATCHABLE) if (patch[k] !== undefined) add(k, patch[k]);
  if (patch.tier_group !== undefined) add("tier_group", patch.tier_group || null);
  if (patch.access_code !== undefined) add("access_code_hash", patch.access_code ? accessCodeHash(id, patch.access_code) : null);
  let guard = "";
  if (patch.quantity !== undefined && patch.quantity !== cur.quantity) {
    if (patch.quantity === null) {
      sets.push("quantity = NULL", "remaining = NULL");
    } else {
      // remaining moves by the same delta; the guard keeps it from going negative (seats already held or sold).
      params.push(patch.quantity);
      const q = `$${params.length}`;
      sets.push(`quantity = ${q}`, `remaining = CASE WHEN quantity IS NULL THEN ${q} - (SELECT COUNT(*) FROM event_tickets et WHERE et.user_id = ticket_types.user_id AND et.ticket_type_id = ticket_types.id AND et.status IN ('valid', 'checked_in'))::int ELSE remaining + ${q} - quantity END`);
      guard = ` AND (CASE WHEN quantity IS NULL THEN ${q} - (SELECT COUNT(*) FROM event_tickets et WHERE et.user_id = ticket_types.user_id AND et.ticket_type_id = ticket_types.id AND et.status IN ('valid', 'checked_in'))::int ELSE remaining + ${q} - quantity END) >= 0`;
    }
  }
  if (sets.length === 0) return cur;
  sets.push("updated_at = NOW()");
  const rows = await withRetry(() => query<{ id: string }>(`UPDATE ticket_types SET ${sets.join(", ")} WHERE id = $1 AND user_id = $2${guard} RETURNING id`, params));
  if (rows.length === 0) throw new TicketingError("quantity_below_sold", "Quantity cannot be lower than the tickets already sold or held", 409);
  return (await getTicketType(dataId, id)) as TicketTypeRecord;
}

/** Remove a type nobody has bought or is holding; otherwise it is deactivated. */
export async function deleteTicketType(dataId: string, id: string): Promise<"deleted" | "deactivated"> {
  const t = await getTicketType(dataId, id);
  if (!t) throw new TicketingError("not_found", "Ticket type not found", 404);
  const used = await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM ticket_order_lines WHERE user_id = $1 AND ticket_type_id = $2`, [dataId, id]);
  const held = await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM ticket_holds WHERE user_id = $1 AND event_id = $2 AND status IN ('active', 'ordered') AND lines LIKE $3`, [dataId, t.event_id, `%${id}%`]);
  if (Number(used?.n ?? 0) > 0 || Number(held?.n ?? 0) > 0) {
    await query(`UPDATE ticket_types SET active = FALSE, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId]);
    return "deactivated";
  }
  await query(`DELETE FROM ticket_types WHERE id = $1 AND user_id = $2`, [id, dataId]);
  return "deleted";
}
