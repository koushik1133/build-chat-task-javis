import { z } from "zod";

/**
 * Events & ticketing — client-safe types, schemas and pure rules (no DB).
 *
 * An event has ticket types; buying creates a short-lived hold (seats are
 * taken by conditional decrements), checkout turns the hold into an order
 * (channel 'events') + invoice, and payment issues one ticket per seat.
 */

export const EVENT_KINDS = ["conference", "workshop", "concert", "meetup", "webinar", "other"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
export const EVENT_STATUSES = ["draft", "published", "cancelled", "completed"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];
export const EVENT_VISIBILITIES = ["public", "unlisted"] as const;
export type EventVisibility = (typeof EVENT_VISIBILITIES)[number];
export const LOCATION_KINDS = ["venue", "online", "hybrid"] as const;
export type LocationKind = (typeof LOCATION_KINDS)[number];
export const TICKET_STATUSES = ["valid", "checked_in", "refunded", "transferred", "void"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const HOLD_STATUSES = ["active", "ordered", "converted", "released", "expired"] as const;
export type HoldStatus = (typeof HOLD_STATUSES)[number];
export const PRICING_KINDS = ["fixed", "pwyw"] as const;
export type PricingKind = (typeof PRICING_KINDS)[number];
export const QUESTION_TYPES = ["text", "select", "checkbox"] as const;
export const SCAN_RESULTS = ["ok", "duplicate", "invalid", "refunded", "void", "wrong_event", "undone"] as const;
export type ScanResult = (typeof SCAN_RESULTS)[number];

export const EVENT_KIND_LABEL: Record<EventKind, string> = { conference: "Conference", workshop: "Workshop", concert: "Concert", meetup: "Meetup", webinar: "Webinar", other: "Event" };
export const EVENT_STATUS_LABEL: Record<EventStatus, string> = { draft: "Draft", published: "On sale", cancelled: "Cancelled", completed: "Completed" };
export const TICKET_STATUS_LABEL: Record<TicketStatus, string> = { valid: "Valid", checked_in: "Checked in", refunded: "Refunded", transferred: "Transferred", void: "Void" };

/** Seats a single order may take across all ticket types. */
export const MAX_SEATS_PER_ORDER = 50;
/** Default cart hold, and the longer window once checkout has created the pay link. */
export const DEFAULT_HOLD_MINUTES = 10;
export const PAYMENT_HOLD_MINUTES = 30;

/* ── schemas ─────────────────────────────────────────────────────────────── */

const iso = z.string().datetime({ offset: true });
const httpsUrl = z
  .string()
  .trim()
  .max(2000)
  .url()
  .refine((u) => /^https?:\/\//i.test(u), "Must be an http(s) URL");
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export const AgendaItemSchema = z
  .object({
    id: z.string().trim().min(1).max(40).optional(),
    title: z.string().trim().min(1).max(200),
    starts_at: iso.nullable().optional(),
    ends_at: iso.nullable().optional(),
    speaker: z.string().trim().max(200).nullable().optional(),
    description: z.string().trim().max(2000).nullable().optional(),
  })
  .strict();
export type AgendaItem = z.infer<typeof AgendaItemSchema>;

export const QuestionSchema = z
  .object({
    id: z.string().trim().regex(/^[a-z0-9_]{1,40}$/, "lowercase letters, digits and _"),
    label: z.string().trim().min(1).max(200),
    type: z.enum(QUESTION_TYPES).default("text"),
    required: z.boolean().default(false),
    options: z.array(z.string().trim().min(1).max(100)).max(30).optional(),
  })
  .strict();
export type Question = z.infer<typeof QuestionSchema>;

const eventFields = {
  title: z.string().trim().min(1).max(200),
  slug: z.string().trim().toLowerCase().regex(SLUG_RE, "lowercase letters, digits and dashes").optional(),
  summary: z.string().trim().max(300).nullable().optional(),
  description_md: z.string().max(20_000).nullable().optional(),
  kind: z.enum(EVENT_KINDS).optional(),
  cover_url: httpsUrl.nullable().optional(),
  location_kind: z.enum(LOCATION_KINDS).optional(),
  venue_name: z.string().trim().max(200).nullable().optional(),
  venue_address: z.string().trim().max(500).nullable().optional(),
  map_url: httpsUrl.nullable().optional(),
  online_url: httpsUrl.nullable().optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
  starts_at: iso,
  ends_at: iso,
  visibility: z.enum(EVENT_VISIBILITIES).optional(),
  capacity: z.number().int().min(1).max(1_000_000).nullable().optional(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
  organiser_name: z.string().trim().max(200).nullable().optional(),
  organiser_email: z.string().trim().toLowerCase().email().max(320).nullable().optional(),
  organiser_phone: z.string().trim().max(40).nullable().optional(),
  refund_policy: z.string().trim().max(4000).nullable().optional(),
  agenda: z.array(AgendaItemSchema).max(100).optional(),
  questions: z.array(QuestionSchema).max(20).optional(),
  survey_id: z.string().max(100).nullable().optional(),
  hold_minutes: z.number().int().min(2).max(60).nullable().optional(),
};

export const EventInputSchema = z.object(eventFields).strict();
export type EventInput = z.infer<typeof EventInputSchema>;
export const EventPatchSchema = z
  .object({ ...eventFields, starts_at: iso.optional(), ends_at: iso.optional() })
  .partial()
  .strict();
export type EventPatch = z.infer<typeof EventPatchSchema>;

const ticketTypeFields = {
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).nullable().optional(),
  pricing: z.enum(PRICING_KINDS).optional(),
  price_minor: z.number().int().min(0).max(100_000_000).optional(),
  min_price_minor: z.number().int().min(0).max(100_000_000).nullable().optional(),
  tax_rate_id: z.string().max(100).nullable().optional(),
  quantity: z.number().int().min(0).max(1_000_000).nullable().optional(),
  sales_start: iso.nullable().optional(),
  sales_end: iso.nullable().optional(),
  min_per_order: z.number().int().min(1).max(MAX_SEATS_PER_ORDER).optional(),
  max_per_order: z.number().int().min(1).max(MAX_SEATS_PER_ORDER).optional(),
  hidden: z.boolean().optional(),
  /** Plain code; only its hash is stored. Empty string clears it. */
  access_code: z.string().trim().max(60).nullable().optional(),
  tier_group: z.string().trim().max(60).nullable().optional(),
  tier_rank: z.number().int().min(0).max(100).optional(),
  sort: z.number().int().min(0).max(10_000).optional(),
  active: z.boolean().optional(),
};
export const TicketTypeInputSchema = z.object(ticketTypeFields).strict();
export type TicketTypeInput = z.infer<typeof TicketTypeInputSchema>;
export const TicketTypePatchSchema = z.object(ticketTypeFields).partial().strict();
export type TicketTypePatch = z.infer<typeof TicketTypePatchSchema>;

export const HoldRequestSchema = z
  .object({
    lines: z
      .array(
        z
          .object({
            ticket_type_id: z.string().min(1).max(100),
            qty: z.number().int().min(1).max(MAX_SEATS_PER_ORDER),
            /** Pay-what-you-want amount per ticket (minor units). */
            amount_minor: z.number().int().min(0).max(100_000_000).optional(),
          })
          .strict()
      )
      .min(1)
      .max(20),
    access_code: z.string().trim().max(60).optional(),
  })
  .strict();
export type HoldRequest = z.infer<typeof HoldRequestSchema>;

export const AttendeeInputSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().toLowerCase().email().max(320),
    answers: z.record(z.string().max(40), z.union([z.string().max(1000), z.boolean()])).optional(),
  })
  .strict();
export type AttendeeInput = z.infer<typeof AttendeeInputSchema>;

export const TicketCheckoutSchema = z
  .object({
    hold_token: z.string().min(10).max(128),
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().toLowerCase().email().max(320),
    phone: z.string().trim().max(40).optional(),
    /** Per ticket type, one entry per seat (missing seats default to the buyer). */
    attendees: z.record(z.string().max(100), z.array(AttendeeInputSchema).max(MAX_SEATS_PER_ORDER)).optional(),
    voucher_codes: z.array(z.string().trim().min(1).max(40)).max(3).optional(),
    consent: z.object({ marketing: z.boolean().optional() }).strict().optional(),
  })
  .strict();
export type TicketCheckoutInput = z.infer<typeof TicketCheckoutSchema>;

export const TransferSchema = z
  .object({ name: z.string().trim().min(1).max(200), email: z.string().trim().toLowerCase().email().max(320) })
  .strict();

export const ScanSchema = z
  .object({
    /** Raw QR payload or a typed ticket code. */
    code: z.string().trim().min(4).max(200),
    gate: z.string().trim().max(60).optional(),
    client_scan_id: z.string().trim().max(80).optional(),
    scanned_at: iso.optional(),
  })
  .strict();
export type ScanInput = z.infer<typeof ScanSchema>;
export const ScanBatchSchema = z.object({ scans: z.array(ScanSchema).min(1).max(200) }).strict();

export const MessageAttendeesSchema = z
  .object({ subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(10_000), include_checked_in: z.boolean().optional() })
  .strict();

export const CancelEventSchema = z.object({ reason: z.string().trim().max(500).optional(), notify: z.boolean().optional() }).strict();

/* ── DTOs (shared by server and client) ─────────────────────────────────── */

export interface EventDTO {
  id: string;
  slug: string;
  title: string;
  summary: string | null;
  description_md: string | null;
  kind: EventKind;
  cover_url: string | null;
  location_kind: LocationKind;
  venue_name: string | null;
  venue_address: string | null;
  map_url: string | null;
  online_url: string | null;
  timezone: string;
  starts_at: string;
  ends_at: string;
  status: EventStatus;
  visibility: EventVisibility;
  capacity: number | null;
  seats_taken: number;
  currency: string;
  organiser_name: string | null;
  organiser_email: string | null;
  organiser_phone: string | null;
  refund_policy: string | null;
  agenda: AgendaItem[];
  questions: Question[];
  survey_id: string | null;
  hold_minutes: number | null;
  published_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface TicketTypeDTO {
  id: string;
  event_id: string;
  name: string;
  description: string | null;
  pricing: PricingKind;
  price_minor: number;
  min_price_minor: number | null;
  currency: string;
  tax_rate_id: string | null;
  quantity: number | null;
  remaining: number | null;
  sold: number;
  sales_start: string | null;
  sales_end: string | null;
  min_per_order: number;
  max_per_order: number;
  hidden: boolean;
  has_access_code: boolean;
  tier_group: string | null;
  tier_rank: number;
  sort: number;
  active: boolean;
  created_at: string;
}

export interface TicketDTO {
  id: string;
  event_id: string;
  ticket_type_id: string;
  ticket_type_name: string | null;
  order_id: string;
  seat_no: number;
  code: string;
  holder_name: string;
  holder_email: string;
  answers: Record<string, string | boolean>;
  contact_id: string | null;
  status: TicketStatus;
  price_minor: number;
  currency: string;
  refunded_minor: number;
  checked_in_at: string | null;
  checked_in_gate: string | null;
  transfer_count: number;
  created_at: string;
}

export type SaleState = "on_sale" | "not_started" | "ended" | "sold_out" | "upcoming_tier" | "inactive";

export interface Availability {
  state: SaleState;
  purchasable: boolean;
  /** Seats still purchasable for this type (null = unlimited). */
  remaining: number | null;
}

/* ── pure rules ─────────────────────────────────────────────────────────── */

type TypeLike = Pick<TicketTypeDTO, "id" | "active" | "remaining" | "sales_start" | "sales_end" | "tier_group" | "tier_rank">;

function windowState(t: TypeLike, now: number): SaleState {
  if (!t.active) return "inactive";
  if (t.sales_end && new Date(t.sales_end).getTime() <= now) return "ended";
  if (t.remaining !== null && t.remaining <= 0) return "sold_out";
  if (t.sales_start && new Date(t.sales_start).getTime() > now) return "not_started";
  return "on_sale";
}

/**
 * Sale state per ticket type, including early-bird ladders: in a tier group
 * only the lowest-ranked tier that is neither sold out nor ended is offered;
 * the next tier switches on automatically once it sells out or its sales end.
 * Event-level capacity (remaining seats) caps every type.
 */
export function resolveAvailability(types: readonly TypeLike[], opts: { now?: Date; eventRemaining?: number | null; eventOpen?: boolean } = {}): Map<string, Availability> {
  const now = (opts.now ?? new Date()).getTime();
  const eventRemaining = opts.eventRemaining ?? null;
  const out = new Map<string, Availability>();
  const groups = new Map<string, TypeLike[]>();
  for (const t of types) {
    if (t.tier_group) {
      const g = groups.get(t.tier_group) ?? [];
      g.push(t);
      groups.set(t.tier_group, g);
    }
  }
  const currentTier = new Map<string, string | null>();
  for (const [g, list] of groups) {
    const sorted = [...list].filter((t) => t.active).sort((a, b) => a.tier_rank - b.tier_rank || a.id.localeCompare(b.id));
    const cur = sorted.find((t) => {
      const s = windowState(t, now);
      return s !== "ended" && s !== "sold_out";
    });
    currentTier.set(g, cur?.id ?? null);
  }
  for (const t of types) {
    let state = windowState(t, now);
    if (t.tier_group && (state === "on_sale" || state === "not_started") && currentTier.get(t.tier_group) !== t.id) state = "upcoming_tier";
    let remaining = t.remaining;
    if (eventRemaining !== null) remaining = remaining === null ? eventRemaining : Math.min(remaining, eventRemaining);
    if (state === "on_sale" && remaining !== null && remaining <= 0) state = "sold_out";
    if (opts.eventOpen === false && state === "on_sale") state = "inactive";
    out.set(t.id, { state, purchasable: state === "on_sale", remaining: remaining === null ? null : Math.max(0, remaining) });
  }
  return out;
}

export interface PricedLine {
  ticket_type_id: string;
  name: string;
  qty: number;
  unit_minor: number;
  tax_rate_id: string | null;
}

export interface SelectionProblem {
  ticket_type_id: string | null;
  code: "unknown_type" | "not_on_sale" | "sold_out" | "min_per_order" | "max_per_order" | "access_code" | "below_minimum" | "too_many" | "duplicate_line";
  message: string;
}

type PriceableType = Pick<TicketTypeDTO, "id" | "name" | "pricing" | "price_minor" | "min_price_minor" | "min_per_order" | "max_per_order" | "hidden" | "tax_rate_id">;

/**
 * Validate a buyer's selection against availability and per-order limits and
 * price it. Hidden types need `unlocked` (access code matched upstream).
 */
export function priceSelection(
  lines: ReadonlyArray<{ ticket_type_id: string; qty: number; amount_minor?: number }>,
  types: readonly PriceableType[],
  availability: Map<string, Availability>,
  unlocked: ReadonlySet<string> = new Set()
): { lines: PricedLine[]; seats: number; problems: SelectionProblem[] } {
  const byId = new Map(types.map((t) => [t.id, t]));
  const problems: SelectionProblem[] = [];
  const out: PricedLine[] = [];
  const seen = new Set<string>();
  let seats = 0;
  for (const l of lines) {
    const t = byId.get(l.ticket_type_id);
    if (!t) {
      problems.push({ ticket_type_id: l.ticket_type_id, code: "unknown_type", message: "That ticket is not available" });
      continue;
    }
    if (seen.has(t.id)) {
      problems.push({ ticket_type_id: t.id, code: "duplicate_line", message: `${t.name} is listed twice` });
      continue;
    }
    seen.add(t.id);
    if (t.hidden && !unlocked.has(t.id)) {
      problems.push({ ticket_type_id: t.id, code: "access_code", message: `${t.name} needs a valid access code` });
      continue;
    }
    const a = availability.get(t.id);
    if (!a || !a.purchasable) {
      problems.push({ ticket_type_id: t.id, code: a?.state === "sold_out" ? "sold_out" : "not_on_sale", message: a?.state === "sold_out" ? `${t.name} is sold out` : `${t.name} is not on sale` });
      continue;
    }
    if (l.qty < t.min_per_order) {
      problems.push({ ticket_type_id: t.id, code: "min_per_order", message: `Choose at least ${t.min_per_order} × ${t.name}` });
      continue;
    }
    if (l.qty > t.max_per_order) {
      problems.push({ ticket_type_id: t.id, code: "max_per_order", message: `At most ${t.max_per_order} × ${t.name} per order` });
      continue;
    }
    if (a.remaining !== null && l.qty > a.remaining) {
      problems.push({ ticket_type_id: t.id, code: "sold_out", message: a.remaining === 0 ? `${t.name} is sold out` : `Only ${a.remaining} × ${t.name} left` });
      continue;
    }
    let unit = t.price_minor;
    if (t.pricing === "pwyw") {
      unit = l.amount_minor ?? t.price_minor;
      const floor = t.min_price_minor ?? 0;
      if (unit < floor) {
        problems.push({ ticket_type_id: t.id, code: "below_minimum", message: `The minimum for ${t.name} is ${floor}` });
        continue;
      }
    }
    seats += l.qty;
    out.push({ ticket_type_id: t.id, name: t.name, qty: l.qty, unit_minor: unit, tax_rate_id: t.tax_rate_id });
  }
  if (seats > MAX_SEATS_PER_ORDER) problems.push({ ticket_type_id: null, code: "too_many", message: `At most ${MAX_SEATS_PER_ORDER} tickets per order` });
  return { lines: out, seats, problems };
}

/** Crockford-style alphabet without I, L, O, U: unambiguous when read aloud or typed at the door. */
export const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function makeTicketCode(randomBytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < 10; i++) s += CODE_ALPHABET[randomBytes[i % randomBytes.length] & 31];
  return s;
}

/** Normalise a typed code: upper-case, strip separators, map look-alikes (O→0, I/L→1). */
export function normaliseTicketCode(raw: string): string {
  return raw.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
}

export function formatTicketCode(code: string): string {
  return code.length === 10 ? `${code.slice(0, 5)}-${code.slice(5)}` : code;
}

/** Default seat holders: provided attendees first, then the buyer for any seat left blank. */
export function seatHolders(qty: number, provided: readonly AttendeeInput[] | undefined, buyer: { name: string; email: string }): AttendeeInput[] {
  const out: AttendeeInput[] = [];
  for (let i = 0; i < qty; i++) out.push(provided?.[i] ?? { name: buyer.name, email: buyer.email });
  return out;
}

/** Required-question check for one attendee; returns the labels that are missing or invalid. */
export function missingAnswers(questions: readonly Question[], answers: Record<string, string | boolean> | undefined): string[] {
  const out: string[] = [];
  for (const q of questions) {
    const v = answers?.[q.id];
    if (q.type === "checkbox") {
      if (q.required && v !== true) out.push(q.label);
      continue;
    }
    const s = typeof v === "string" ? v.trim() : "";
    if (q.required && !s) out.push(q.label);
    else if (s && q.type === "select" && q.options && !q.options.includes(s)) out.push(q.label);
  }
  return out;
}

export function slugify(title: string): string {
  const s = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return s || "event";
}

/* ── calendar file ──────────────────────────────────────────────────────── */

function icsEscape(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}
function icsDate(isoStr: string): string {
  return new Date(isoStr).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}
/** Fold lines at 75 octets (RFC 5545 §3.1). */
function fold(line: string): string {
  if (line.length <= 74) return line;
  const parts: string[] = [];
  for (let i = 0; i < line.length; i += 73) parts.push((i === 0 ? "" : " ") + line.slice(i, i + 73));
  return parts.join("\r\n");
}

export function buildEventIcs(e: { uid: string; title: string; starts_at: string; ends_at: string; description?: string | null; location?: string | null; url?: string | null; organiser_email?: string | null; status?: EventStatus }, now: Date = new Date()): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//KernelHub//Events//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${icsEscape(e.uid)}`,
    `DTSTAMP:${icsDate(now.toISOString())}`,
    `DTSTART:${icsDate(e.starts_at)}`,
    `DTEND:${icsDate(e.ends_at)}`,
    `SUMMARY:${icsEscape(e.title)}`,
  ];
  if (e.description) lines.push(`DESCRIPTION:${icsEscape(e.description.slice(0, 2000))}`);
  if (e.location) lines.push(`LOCATION:${icsEscape(e.location)}`);
  if (e.url) lines.push(`URL:${icsEscape(e.url)}`);
  if (e.organiser_email) lines.push(`ORGANIZER:mailto:${icsEscape(e.organiser_email)}`);
  lines.push(`STATUS:${e.status === "cancelled" ? "CANCELLED" : "CONFIRMED"}`, "END:VEVENT", "END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

/* ── reporting helpers ──────────────────────────────────────────────────── */

/** Daily tickets-sold series for a sparkline, oldest first, zero-filled. */
export function dailySeries(rows: ReadonlyArray<{ day: string; n: number }>, days: number, now: Date = new Date()): Array<{ day: string; n: number }> {
  const byDay = new Map(rows.map((r) => [r.day.slice(0, 10), r.n]));
  const out: Array<{ day: string; n: number }> = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86_400_000).toISOString().slice(0, 10);
    out.push({ day: d, n: byDay.get(d) ?? 0 });
  }
  return out;
}

/** SVG polyline points for a sparkline in a w×h box. */
export function sparklinePoints(values: readonly number[], w = 120, h = 28): string {
  if (values.length === 0) return "";
  const max = Math.max(1, ...values);
  const step = values.length > 1 ? w / (values.length - 1) : 0;
  return values.map((v, i) => `${Math.round(i * step * 10) / 10},${Math.round((h - (v / max) * (h - 2) - 1) * 10) / 10}`).join(" ");
}

/** CSV cell with spreadsheet-formula guard. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function attendeesCsv(rows: readonly TicketDTO[], questions: readonly Question[]): string {
  const head = ["code", "holder_name", "holder_email", "ticket_type", "status", "price_minor", "currency", "checked_in_at", "gate", ...questions.map((q) => q.label)];
  const body = rows.map((t) =>
    [formatTicketCode(t.code), t.holder_name, t.holder_email, t.ticket_type_name ?? "", t.status, t.price_minor, t.currency, t.checked_in_at ?? "", t.checked_in_gate ?? "", ...questions.map((q) => {
      const v = t.answers[q.id];
      return typeof v === "boolean" ? (v ? "yes" : "no") : v ?? "";
    })].map(csvCell).join(",")
  );
  return [head.map(csvCell).join(","), ...body].join("\n") + "\n";
}

const EN_LOCATION_LABELS = { online: "Online", placeAndOnline: (place: string) => `${place} + online`, hybrid: "Online + in person", tba: "Venue to be announced" };

export function eventLocationText(e: Pick<EventDTO, "location_kind" | "venue_name" | "venue_address">, labels: typeof EN_LOCATION_LABELS = EN_LOCATION_LABELS): string {
  if (e.location_kind === "online") return labels.online;
  const place = [e.venue_name, e.venue_address].filter(Boolean).join(", ");
  return e.location_kind === "hybrid" ? (place ? labels.placeAndOnline(place) : labels.hybrid) : place || labels.tba;
}

/** Human date range in the event's time zone. */
export function formatEventWhen(e: Pick<EventDTO, "starts_at" | "ends_at" | "timezone">, locale = "en-US"): string {
  const tz = e.timezone || "UTC";
  try {
    const start = new Date(e.starts_at);
    const end = new Date(e.ends_at);
    const day = (d: Date) => d.toLocaleDateString(locale, { timeZone: tz, weekday: "short", day: "numeric", month: "short", year: "numeric" });
    const time = (d: Date) => d.toLocaleTimeString(locale, { timeZone: tz, hour: "numeric", minute: "2-digit" });
    const sameDay = day(start) === day(end);
    return sameDay ? `${day(start)}, ${time(start)} – ${time(end)} (${tz})` : `${day(start)} ${time(start)} – ${day(end)} ${time(end)} (${tz})`;
  } catch {
    return `${e.starts_at} – ${e.ends_at}`;
  }
}

/** Contact tag marking event attendees (marketing audiences filter on it, with consent). Max 60 chars like every tag. */
export function attendeeTag(slug: string): string {
  return `event:${slug}`.slice(0, 60);
}

/* ── wall-clock ↔ UTC in an IANA zone (for datetime-local inputs) ──────── */

function zoneParts(ms: number, tz: string): { y: number; mo: number; d: number; h: number; mi: number } {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute) };
}

/** "YYYY-MM-DDTHH:mm" as seen on a wall clock in `tz`. */
export function utcToZonedInput(iso: string, tz: string): string {
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return "";
  const p = zoneParts(ms, tz);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${p.y}-${two(p.mo)}-${two(p.d)}T${two(p.h)}:${two(p.mi)}`;
}

/** Wall-clock "YYYY-MM-DDTHH:mm" in `tz` → ISO UTC (two-pass offset correction handles DST edges). */
export function zonedInputToUtc(local: string, tz: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return null;
  const want = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  let guess = want;
  for (let i = 0; i < 2; i++) {
    const p = zoneParts(guess, tz);
    const seen = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi);
    guess += want - seen;
  }
  return new Date(guess).toISOString();
}
