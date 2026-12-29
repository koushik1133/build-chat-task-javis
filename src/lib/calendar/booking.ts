import { createHash, randomBytes, randomUUID } from "crypto";
import { isUndefinedColumn, query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { recordConsent, type ConsentSubject } from "@/lib/privacy/consent";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { captureContactLanguage } from "@/lib/crm/contact-language";
import { emailText, renderEmail } from "@/lib/i18n/email";
import { formatDate, formatTime } from "@/lib/i18n/format";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import type { I18nBundle } from "@/lib/i18n/public";
import { externalBusyIntervals } from "@/lib/calsync/busy";
import { listSlots, wouldClash, zonedParts, type AvailabilityRule, type Interval } from "@/lib/calendar/slots";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { advancedSlots, isAdvanced, loadTypeConfig, moveAllocations, releaseAllocations, resolveAssignment, resourceConflicts, setAllocations, staffAllocation, staffConflicts, type TypeConfig } from "@/lib/scheduling/availability";
import type { OfferedSlot } from "@/lib/scheduling/engine";
import { parseAddress, parseStringArray, type SiteAddress } from "@/lib/scheduling/pure";
import { checkPeople } from "./move-checks";
import type { JobMove, MoveWarning } from "./move-request";

/**
 * Booking domain: calendars, availability, booking types, bookings.
 *
 * All rows live under the org data id (`user_id`). Slot maths is in
 * `./slots.ts`; this module only loads rows, re-checks clashes inside a
 * transaction, and fans out notifications/events.
 */

export class BookingConflictError extends Error {
  constructor(message = "That time is no longer available.") {
    super(message);
    this.name = "BookingConflictError";
  }
}

export class BookingValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BookingValidationError";
  }
}

export interface CalendarRow {
  id: string;
  user_id: string;
  name: string;
  timezone: string;
  color: string | null;
  created_at: string;
}

export interface RuleRow extends AvailabilityRule {
  id: string;
  calendar_id: string;
}

export interface BookingTypeRow {
  id: string;
  user_id: string;
  calendar_id: string;
  slug: string;
  name: string;
  description: string | null;
  duration_minutes: number;
  buffer_before: number;
  buffer_after: number;
  min_notice_minutes: number;
  max_days_ahead: number;
  price_minor: number | null;
  currency: string | null;
  active: boolean;
  created_at: string;
}

export type BookingStatus = "confirmed" | "cancelled" | "completed" | "no_show";
export type BookingSource = "manual" | "public" | "agent" | "portal";

export interface BookingRow {
  id: string;
  user_id: string;
  calendar_id: string;
  booking_type_id: string | null;
  contact_id: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  starts_at: string;
  ends_at: string;
  status: BookingStatus;
  notes: string | null;
  source: BookingSource;
  created_at: string;
  updated_at: string;
}

export const BOOKING_COLS =
  "id, user_id, calendar_id, booking_type_id, contact_id, name, email, phone, starts_at, ends_at, status, notes, source, created_at, updated_at";

export const BOOKING_TYPE_COLS =
  "id, user_id, calendar_id, slug, name, description, duration_minutes, buffer_before, buffer_after, min_notice_minutes, max_days_ahead, price_minor, currency, active, created_at";

const MS_PER_MIN = 60_000;

export function hashCancelToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Timezone from organizations.settings JSON, falling back to UTC. */
export async function orgTimezone(dataId: string): Promise<string> {
  try {
    const org = await queryOne<{ settings: string | null }>(
      `SELECT settings FROM organizations WHERE owner_user_id = $1`,
      [dataId]
    );
    if (org?.settings) {
      const parsed: unknown = JSON.parse(org.settings);
      const tz = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>).timezone : null;
      if (typeof tz === "string" && isValidTimezone(tz)) return tz;
    }
  } catch {
    // fall through
  }
  return "UTC";
}

/** First calendar for the org, created with Mon–Fri 9–17 rules when missing. */
export async function ensureDefaultCalendar(dataId: string): Promise<CalendarRow> {
  const existing = await queryOne<CalendarRow>(
    `SELECT id, user_id, name, timezone, color, created_at FROM calendars WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1`,
    [dataId]
  );
  if (existing) return existing;

  const id = randomUUID();
  const timezone = await orgTimezone(dataId);
  await query(
    `INSERT INTO calendars (id, user_id, name, timezone, color) VALUES ($1, $2, 'Main calendar', $3, '#6366f1')`,
    [id, dataId, timezone]
  );
  for (const weekday of [1, 2, 3, 4, 5]) {
    await query(
      `INSERT INTO availability_rules (id, calendar_id, weekday, start_minute, end_minute) VALUES ($1, $2, $3, $4, $5)`,
      [randomUUID(), id, weekday, 9 * 60, 17 * 60]
    );
  }
  const row = await queryOne<CalendarRow>(
    `SELECT id, user_id, name, timezone, color, created_at FROM calendars WHERE id = $1`,
    [id]
  );
  if (!row) throw new Error("calendar creation failed");
  return row;
}

export async function listRules(calendarId: string): Promise<RuleRow[]> {
  return query<RuleRow>(
    `SELECT id, calendar_id, weekday, start_minute, end_minute FROM availability_rules WHERE calendar_id = $1 ORDER BY weekday, start_minute`,
    [calendarId]
  );
}

/** Replace the full weekly rule set for a calendar. */
export async function replaceRules(
  calendarId: string,
  rules: Array<{ weekday: number; start_minute: number; end_minute: number }>
): Promise<RuleRow[]> {
  for (const r of rules) {
    if (!Number.isInteger(r.weekday) || r.weekday < 0 || r.weekday > 6) throw new BookingValidationError("weekday must be 0-6");
    if (!Number.isInteger(r.start_minute) || !Number.isInteger(r.end_minute) || r.start_minute < 0 || r.end_minute > 1440 || r.end_minute <= r.start_minute) {
      throw new BookingValidationError("rule minutes must satisfy 0 <= start < end <= 1440");
    }
  }
  await withRetry(() => transaction(async (client) => {
    await client.query(`DELETE FROM availability_rules WHERE calendar_id = $1`, [calendarId]);
    for (const r of rules) {
      await client.query(
        `INSERT INTO availability_rules (id, calendar_id, weekday, start_minute, end_minute) VALUES ($1, $2, $3, $4, $5)`,
        [randomUUID(), calendarId, r.weekday, r.start_minute, r.end_minute]
      );
    }
  }));
  return listRules(calendarId);
}

export async function getBookingType(dataId: string, id: string): Promise<BookingTypeRow | null> {
  return queryOne<BookingTypeRow>(`SELECT ${BOOKING_TYPE_COLS} FROM booking_types WHERE user_id = $1 AND id = $2`, [dataId, id]);
}

export async function getBookingTypeBySlug(dataId: string, slug: string): Promise<BookingTypeRow | null> {
  return queryOne<BookingTypeRow>(`SELECT ${BOOKING_TYPE_COLS} FROM booking_types WHERE user_id = $1 AND slug = $2`, [dataId, slug]);
}

/** Resolve an org by its public slug → data id. */
export async function resolveOrgBySlug(orgSlug: string): Promise<{ dataId: string; name: string; slug: string } | null> {
  const org = await queryOne<{ owner_user_id: string; name: string; slug: string }>(
    `SELECT owner_user_id, name, slug FROM organizations WHERE slug = $1`,
    [orgSlug]
  );
  return org ? { dataId: org.owner_user_id, name: org.name, slug: org.slug } : null;
}

/* ---------- availability ---------- */

async function busyIntervals(calendarId: string, from: Date, to: Date, dataId?: string): Promise<{ existing: Interval[]; blocks: Interval[]; external: Interval[] }> {
  const pad = 24 * 60 * MS_PER_MIN; // buffers never exceed a day
  const lo = new Date(from.getTime() - pad).toISOString();
  const hi = new Date(to.getTime() + pad).toISOString();
  const [b, k, external] = await Promise.all([
    query<{ starts_at: string; ends_at: string }>(
      `SELECT starts_at, ends_at FROM bookings WHERE calendar_id = $1 AND status = 'confirmed' AND starts_at < $3 AND ends_at > $2`,
      [calendarId, lo, hi]
    ),
    query<{ starts_at: string; ends_at: string }>(
      `SELECT starts_at, ends_at FROM calendar_blocks WHERE calendar_id = $1 AND starts_at < $3 AND ends_at > $2`,
      [calendarId, lo, hi]
    ),
    dataId ? externalBusyIntervals(dataId, new Date(lo), new Date(hi)) : Promise.resolve([] as Interval[]),
  ]);
  const toI = (r: { starts_at: string; ends_at: string }): Interval => ({ start: new Date(r.starts_at), end: new Date(r.ends_at) });
  return { existing: b.map(toI), blocks: k.map(toI), external };
}

export async function availableSlots(
  type: BookingTypeRow,
  from: Date,
  to: Date,
  now = new Date()
): Promise<{ timezone: string; slots: string[] }> {
  // Scheduling 2.0: staff assignment, required resources and group seats go through the extended engine.
  const cfg = await loadTypeConfig(type.user_id, type.id);
  if (isAdvanced(cfg)) {
    const adv = await advancedSlots(type, cfg, from, to, now);
    return { timezone: adv.timezone, slots: adv.slots.map((s) => s.start) };
  }
  const cal = await queryOne<{ timezone: string }>(`SELECT timezone FROM calendars WHERE id = $1`, [type.calendar_id]);
  const timezone = cal?.timezone ?? "UTC";
  const [rules, busy] = await Promise.all([listRules(type.calendar_id), busyIntervals(type.calendar_id, from, to, type.user_id)]);
  const slots = listSlots({ rules, existing: busy.existing, blocks: busy.blocks, busy: busy.external, type, from, to, now, timezone });
  return { timezone, slots };
}

/* ---------- create / cancel ---------- */

export interface CreateBookingInput {
  calendarId?: string;
  bookingTypeId?: string | null;
  contactId?: string | null;
  name: string;
  email?: string | null;
  phone?: string | null;
  startsAt: string | Date;
  /** Required when no booking type is given. */
  durationMinutes?: number;
  notes?: string | null;
  source: BookingSource;
  /** Skip availability-rule checks (manual/agent bookings may sit outside hours). */
  ignoreRules?: boolean;
  /** Ask for a specific staff member (booking types with staff assignment). */
  staffId?: string | null;
  /** Recurring appointment series this booking belongs to (`recurrences.id`). */
  seriesId?: string | null;
  /** Suppress the per-booking customer email and team notice (a series sends one summary of each instead). */
  quiet?: boolean;
  /** Booker's language (BCP-47) — stored on the CRM contact when it has none yet. */
  language?: string | null;
  /** Where a home-visit appointment takes place (already validated with `parseVisitAddress`). */
  siteAddress?: SiteAddress | null;
}

export interface CreatedBooking {
  booking: BookingRow;
  /** Plain cancel token — shown once to the customer. */
  cancelToken: string;
  /** True when this booking created the CRM contact (vs matched an existing one or none). */
  contactCreated: boolean;
  /** Links the customer needs to keep the time: a deposit to pay, a card to save. */
  payment: { depositUrl: string | null; cardUrl: string | null };
}

function fmtWhen(iso: string, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

/** Booking time inside a customer message: the legacy format for English, else the recipient's locale (same timezone). */
export function whenFor(iso: string, timezone: string, i18n: Pick<I18nBundle, "locale" | "tag">): string {
  if (i18n.locale === "en") return fmtWhen(iso, timezone);
  return emailText("email.notify.dateAtTime", i18n.locale, {
    date: formatDate(iso, i18n.tag, { dateStyle: "full", timeZone: timezone }),
    time: formatTime(iso, i18n.tag, { timeZone: timezone, withZone: true }),
  });
}

/** Find an existing contact by email/phone, or create one. Returns the id and whether this booking created it. */
export async function upsertBookingContact(dataId: string, input: { name: string; email?: string | null; phone?: string | null; language?: string | null }): Promise<{ id: string; created: boolean } | null> {
  try {
    const email = input.email?.trim().toLowerCase() || null;
    const phone = input.phone?.trim() || null;
    if (!email && !phone) return null;
    const existing = await queryOne<{ id: string }>(
      `SELECT id FROM crm_contacts WHERE user_id = $1 AND ((($2::text IS NOT NULL) AND LOWER(email) = $2) OR (($3::text IS NOT NULL) AND phone = $3)) LIMIT 1`,
      [dataId, email, phone]
    );
    if (existing) {
      if (input.language) await captureContactLanguage(dataId, existing.id, input.language);
      return { id: existing.id, created: false };
    }
    const id = randomUUID();
    await query(
      `INSERT INTO crm_contacts (id, user_id, domain, full_name, email, phone, tags, lifecycle, notes, last_contact)
       VALUES ($1, $2, 'general', $3, $4, $5, '["booking"]', 'lead', NULL, NOW())`,
      [id, dataId, input.name.trim().slice(0, 200), email, phone]
    );
    if (input.language) await captureContactLanguage(dataId, id, input.language);
    await emitEvent(dataId, { type: "crm.contact.created", entity: "contact", entityId: id, data: { source: "booking" } });
    return { id, created: true };
  } catch (err) {
    console.error("[booking] contact upsert failed:", err);
    return null;
  }
}

/** Where a booking form's marketing consent is recorded (pure; see `recordBookingConsent`). */
export function consentSubjectForBooking(b: { id: string; contact_id: string | null; contactCreated: boolean }): ConsentSubject {
  // An unverified public form must never flip consent on an existing customer's record: only a
  // contact this very booking created takes the consent; otherwise it lives on the booking itself.
  return b.contactCreated && b.contact_id ? { kind: "contact", id: b.contact_id } : { kind: "booking", id: b.id };
}

/**
 * Record `consent: { marketing }` from a public booking form for email + SMS,
 * against the contact when the booking created it, else against the booking.
 */
export async function recordBookingConsent(
  dataId: string,
  created: Pick<CreatedBooking, "booking" | "contactCreated">,
  marketing: boolean,
  evidence: { ip?: string | null; ua?: string | null; text_version?: string | null }
): Promise<ConsentSubject> {
  const subject = consentSubjectForBooking({ id: created.booking.id, contact_id: created.booking.contact_id, contactCreated: created.contactCreated });
  const status = marketing ? "granted" : "withdrawn";
  for (const purpose of ["marketing_email", "marketing_sms"] as const) {
    await recordConsent(dataId, subject, purpose, status, "form", evidence).catch(() => undefined);
  }
  return subject;
}

export async function createBooking(dataId: string, input: CreateBookingInput): Promise<CreatedBooking> {
  const name = input.name?.trim();
  if (!name) throw new BookingValidationError("name is required");
  const start = new Date(input.startsAt);
  if (Number.isNaN(start.getTime())) throw new BookingValidationError("startsAt must be a valid date");

  let type: BookingTypeRow | null = null;
  if (input.bookingTypeId) {
    type = await getBookingType(dataId, input.bookingTypeId);
    if (!type) throw new BookingValidationError("unknown booking type");
    if (!type.active && input.source === "public") throw new BookingValidationError("booking type is not active");
  }
  const calendarId = type?.calendar_id ?? input.calendarId ?? (await ensureDefaultCalendar(dataId)).id;
  const cal = await queryOne<CalendarRow>(
    `SELECT id, user_id, name, timezone, color, created_at FROM calendars WHERE id = $1 AND user_id = $2`,
    [calendarId, dataId]
  );
  if (!cal) throw new BookingValidationError("unknown calendar");

  const duration = type?.duration_minutes ?? input.durationMinutes ?? 30;
  if (!Number.isFinite(duration) || duration < 5 || duration > 24 * 60) throw new BookingValidationError("invalid duration");
  const end = new Date(start.getTime() + duration * MS_PER_MIN);
  const buffers = { before: type?.buffer_before ?? 0, after: type?.buffer_after ?? 0 };

  // Scheduling 2.0 types resolve a staff member / resources / a seat instead of the calendar-wide clash test.
  let cfg: TypeConfig | null = null;
  let assignment: OfferedSlot | null = null;
  if (type) {
    const c = await loadTypeConfig(dataId, type.id);
    if (isAdvanced(c)) {
      cfg = c;
      assignment = await resolveAssignment(type, c, start, { staffId: input.staffId ?? null, ignoreRules: input.ignoreRules, skipExternal: input.ignoreRules });
      if (!assignment) throw new BookingConflictError();
    }
  }

  // Rule/notice/horizon check for public + portal + agent bookings.
  if (!input.ignoreRules && !cfg) {
    const t = type ?? { duration_minutes: duration, buffer_before: 0, buffer_after: 0, min_notice_minutes: 0, max_days_ahead: 365 };
    const rules = await listRules(calendarId);
    const { existing, blocks, external } = await busyIntervals(calendarId, start, end, dataId);
    const slots = listSlots({
      rules,
      existing,
      blocks,
      busy: external,
      type: t,
      from: new Date(start.getTime() - 1),
      to: new Date(end.getTime() + 1),
      now: new Date(),
      timezone: cal.timezone,
    });
    if (!slots.includes(start.toISOString())) throw new BookingConflictError();
  }

  const upserted = input.contactId ? null : await upsertBookingContact(dataId, input);
  const contactId = input.contactId ?? upserted?.id ?? null;
  const contactCreated = upserted?.created ?? false;
  const id = randomUUID();
  const cancelToken = randomBytes(24).toString("base64url");

  await withRetry(() => transaction(async (client) => {
    await lockForBooking((s, p) => client.query(s, p), dataId, calendarId, assignment);
    const lo = new Date(start.getTime() - 24 * 60 * MS_PER_MIN).toISOString();
    const hi = new Date(end.getTime() + 24 * 60 * MS_PER_MIN).toISOString();
    const rows = await client.query<{ starts_at: string; ends_at: string }>(
      `SELECT starts_at, ends_at FROM bookings WHERE calendar_id = $1 AND status = 'confirmed' AND starts_at < $3 AND ends_at > $2`,
      [calendarId, lo, hi]
    );
    const blocks = await client.query<{ starts_at: string; ends_at: string }>(
      `SELECT starts_at, ends_at FROM calendar_blocks WHERE calendar_id = $1 AND starts_at < $3 AND ends_at > $2`,
      [calendarId, lo, hi]
    );
    if (cfg && assignment && type) {
      // Re-check inside the transaction: blocks, the assigned staff, the required resources and the seat count.
      if (wouldClash({ start, end }, blocks.rows.map((r) => ({ start: new Date(r.starts_at), end: new Date(r.ends_at) })))) throw new BookingConflictError();
      const seats = await client.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM bookings WHERE user_id = $1 AND booking_type_id = $2 AND status = 'confirmed' AND starts_at = $3`,
        [dataId, type.id, start.toISOString()]
      );
      const taken = Number(seats.rows[0]?.n ?? 0);
      if (taken >= cfg.capacity) throw new BookingConflictError();
      if (taken === 0) {
        if (assignment.staffIds.length > 0) {
          const sb = await client.query<{ starts_at: string; ends_at: string }>(
            `SELECT starts_at, ends_at FROM bookings WHERE user_id = $1 AND staff_id = ANY($2::text[]) AND status = 'confirmed' AND starts_at < $4 AND ends_at > $3`,
            [dataId, assignment.staffIds, lo, hi]
          );
          if (wouldClash({ start, end }, sb.rows.map((r) => ({ start: new Date(r.starts_at), end: new Date(r.ends_at) })), buffers)) throw new BookingConflictError();
        }
        if (assignment.staffIds.length > 0) {
          const held = await client.query<{ starts_at: string; ends_at: string }>(
            `SELECT starts_at, ends_at FROM resource_allocations WHERE user_id = $1 AND resource_id = ANY($2::text[]) AND starts_at < $4 AND ends_at > $3`,
            [dataId, assignment.staffIds.map(staffAllocation), lo, hi]
          );
          if (wouldClash({ start, end }, held.rows.map((r) => ({ start: new Date(r.starts_at), end: new Date(r.ends_at) })), buffers)) throw new BookingConflictError();
          // The row names one person; everyone else on a collective booking is held too.
          for (const sid of assignment.staffIds.slice(1)) {
            await client.query(
              `INSERT INTO resource_allocations (id, user_id, resource_id, ref_kind, ref_id, starts_at, ends_at, created_at) VALUES ($1, $2, $3, 'booking', $4, $5, $6, NOW())`,
              [randomUUID(), dataId, staffAllocation(sid), id, start.toISOString(), end.toISOString()]
            );
          }
        }
        if (assignment.resourceIds.length > 0) {
          const rb = await client.query<{ starts_at: string; ends_at: string }>(
            `SELECT starts_at, ends_at FROM resource_allocations WHERE user_id = $1 AND resource_id = ANY($2::text[]) AND starts_at < $4 AND ends_at > $3`,
            [dataId, assignment.resourceIds, lo, hi]
          );
          if (wouldClash({ start, end }, rb.rows.map((r) => ({ start: new Date(r.starts_at), end: new Date(r.ends_at) })), buffers)) throw new BookingConflictError();
          for (const rid of assignment.resourceIds) {
            await client.query(
              `INSERT INTO resource_allocations (id, user_id, resource_id, ref_kind, ref_id, starts_at, ends_at, created_at) VALUES ($1, $2, $3, 'booking', $4, $5, $6, NOW())`,
              [randomUUID(), dataId, rid, id, start.toISOString(), end.toISOString()]
            );
          }
        }
      }
    } else {
      const busy: Interval[] = [...rows.rows, ...blocks.rows].map((r) => ({ start: new Date(r.starts_at), end: new Date(r.ends_at) }));
      if (wouldClash({ start, end }, busy, buffers)) throw new BookingConflictError();
    }
    await client.query(
      `INSERT INTO bookings (id, user_id, calendar_id, booking_type_id, contact_id, name, email, phone, starts_at, ends_at, status, notes, source, cancel_token_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'confirmed', $11, $12, $13)`,
      [
        id,
        dataId,
        calendarId,
        type?.id ?? null,
        contactId,
        name.slice(0, 200),
        input.email?.trim().toLowerCase().slice(0, 320) || null,
        input.phone?.trim().slice(0, 40) || null,
        start.toISOString(),
        end.toISOString(),
        input.notes?.trim().slice(0, 2000) || null,
        input.source,
        hashCancelToken(cancelToken),
      ]
    );
    // Separate statement so a database without the scheduling 2.0 columns still takes plain bookings.
    const staffId = assignment?.staffIds[0] ?? null;
    if (staffId || input.seriesId) {
      await client.query(`UPDATE bookings SET staff_id = $3, series_id = $4 WHERE user_id = $1 AND id = $2`, [dataId, id, staffId, input.seriesId ?? null]);
    }
  }));

  const booking = await queryOne<BookingRow>(`SELECT ${BOOKING_COLS} FROM bookings WHERE id = $1`, [id]);
  if (!booking) throw new Error("booking insert failed");
  if (input.siteAddress) {
    // Its own statement: a database without the column still takes the booking (the address is logged, not lost silently).
    await query(`UPDATE bookings SET site_address = $3 WHERE user_id = $1 AND id = $2`, [dataId, id, JSON.stringify(input.siteAddress)]).catch((err) => console.error("[booking] site address not stored:", err));
  }

  const when = fmtWhen(booking.starts_at, cal.timezone);
  const label = type?.name ?? "Appointment";
  const cancelUrl = `${(process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/$/, "")}/book/cancel/${cancelToken}`;

  try {
    if (booking.email && !input.quiet) {
      const i18n = await getRecipientI18n(dataId, { contactId: booking.contact_id, email: booking.email });
      const msg = renderEmail("bookingConfirmed", i18n.locale, {
        label: type?.name ?? emailText("email.bookingConfirmed.defaultLabel", i18n.locale),
        when: whenFor(booking.starts_at, cal.timezone, i18n),
        name: booking.name,
        duration,
        cancelUrl,
      });
      await enqueueNotification(dataId, {
        channel: "email",
        recipient: booking.email,
        subject: msg.subject,
        body: msg.body,
        data: { bookingId: id, kind: "booking.confirmation", locale: i18n.locale },
      });
    }
    if (!input.quiet) await enqueueNotification(dataId, {
      channel: "in_app",
      recipient: dataId,
      subject: `New booking: ${booking.name}`,
      body: `${label} with ${booking.name} on ${when} (${booking.source}).`,
      data: { bookingId: id, kind: "booking.created", href: "/calendar" },
    });
  } catch (err) {
    console.error("[booking] notification enqueue failed:", err);
  }

  await emitEvent(dataId, {
    type: "booking.created",
    entity: "booking",
    entityId: id,
    data: { name: booking.name, email: booking.email, startsAt: booking.starts_at, endsAt: booking.ends_at, bookingTypeId: type?.id ?? null, source: booking.source, contactId },
  });

  let payment: CreatedBooking["payment"] = { depositUrl: null, cardUrl: null };
  if (type && input.source !== "manual") {
    try {
      const { requestBookingPayment } = await import("@/lib/payment-plans/hooks");
      payment = await requestBookingPayment(dataId, { id, contactId, email: booking.email, label: type.name, bookingTypeId: type.id });
    } catch (err) {
      console.error("[booking] payment request failed:", err);
    }
  }
  return { booking, cancelToken, contactCreated, payment };
}

export async function getBooking(dataId: string, id: string): Promise<BookingRow | null> {
  return queryOne<BookingRow>(`SELECT ${BOOKING_COLS} FROM bookings WHERE user_id = $1 AND id = $2`, [dataId, id]);
}

export interface BookingExtras {
  /** Where a home-visit appointment takes place. */
  site_address: SiteAddress | null;
  /** The invoice raised for the finished appointment (may be void: see `getBookingBilling`). */
  invoice_id: string | null;
}

/**
 * Columns added after the first release (`site_address`, `invoice_id`) are read on their own, so a database that has
 * not been migrated yet still serves plain bookings.
 */
export async function getBookingExtras(dataId: string, ids: readonly string[]): Promise<Map<string, BookingExtras>> {
  const out = new Map<string, BookingExtras>();
  if (ids.length === 0) return out;
  try {
    const rows = await query<{ id: string; site_address: string | null; invoice_id: string | null }>(`SELECT id, site_address, invoice_id FROM bookings WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, [...new Set(ids)]]);
    for (const r of rows) out.set(r.id, { site_address: parseAddress(r.site_address), invoice_id: r.invoice_id });
  } catch (err) {
    if (!isUndefinedColumn(err)) throw err;
  }
  return out;
}

/** Booking types whose public page asks for the visit address (`booking_types.home_visit`). */
export async function homeVisitTypeIds(dataId: string, typeIds?: readonly string[]): Promise<Set<string>> {
  try {
    const rows = typeIds
      ? typeIds.length === 0 ? [] : await query<{ id: string }>(`SELECT id FROM booking_types WHERE user_id = $1 AND home_visit = TRUE AND id = ANY($2::text[])`, [dataId, [...typeIds]])
      : await query<{ id: string }>(`SELECT id FROM booking_types WHERE user_id = $1 AND home_visit = TRUE`, [dataId]);
    return new Set(rows.map((r) => r.id));
  } catch (err) {
    if (!isUndefinedColumn(err)) throw err;
    return new Set();
  }
}

/** Turn the "ask for the visit address" setting on or off. False when the type is not in this workspace. */
export async function setTypeHomeVisit(dataId: string, typeId: string, on: boolean): Promise<boolean> {
  const rows = await query<{ id: string }>(`UPDATE booking_types SET home_visit = $3 WHERE user_id = $1 AND id = $2 RETURNING id`, [dataId, typeId, on]);
  return rows.length > 0;
}

/** How many days after a visit customers usually come back, per booking type that has one set (`booking_types.rebook_after_days`). */
export async function rebookIntervals(dataId: string): Promise<Record<string, number>> {
  try {
    const rows = await query<{ id: string; rebook_after_days: number }>(`SELECT id, rebook_after_days FROM booking_types WHERE user_id = $1 AND rebook_after_days > 0`, [dataId]);
    return Object.fromEntries(rows.map((r) => [r.id, Number(r.rebook_after_days)]));
  } catch (err) {
    if (!isUndefinedColumn(err)) throw err;
    return {};
  }
}

/** Set or clear (null) the usual gap between visits. False when the type is not in this workspace. */
export async function setTypeRebookAfter(dataId: string, typeId: string, days: number | null): Promise<boolean> {
  const rows = await query<{ id: string }>(`UPDATE booking_types SET rebook_after_days = $3 WHERE user_id = $1 AND id = $2 RETURNING id`, [dataId, typeId, days]);
  return rows.length > 0;
}

export interface ListBookingsOptions {
  /** Bookings starting at/after this instant. */
  from?: Date | null;
  /** Bookings starting before this instant. */
  to?: Date | null;
  status?: BookingStatus | null;
  limit?: number;
  /** Newest first (created_at DESC, id DESC) — cursor-friendly. */
  cursor?: Cursor | null;
}

/** Newest-first listing for the public API (the calendar UI queries by range in its own route). */
export async function listBookings(dataId: string, opts: ListBookingsOptions = {}): Promise<BookingRow[]> {
  const params: unknown[] = [dataId];
  let sql = `SELECT ${BOOKING_COLS} FROM bookings WHERE user_id = $1`;
  if (opts.from) {
    params.push(opts.from.toISOString());
    sql += ` AND starts_at >= $${params.length}`;
  }
  if (opts.to) {
    params.push(opts.to.toISOString());
    sql += ` AND starts_at < $${params.length}`;
  }
  if (opts.status) {
    params.push(opts.status);
    sql += ` AND status = $${params.length}`;
  }
  sql += keysetClause(opts.cursor, params);
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  sql += ` ORDER BY ${keysetOrder()} LIMIT $${params.length}`;
  return query<BookingRow>(sql, params);
}

export async function listBookingTypes(dataId: string, opts: { activeOnly?: boolean } = {}): Promise<BookingTypeRow[]> {
  return query<BookingTypeRow>(
    `SELECT ${BOOKING_TYPE_COLS} FROM booking_types WHERE user_id = $1${opts.activeOnly ? " AND active = TRUE" : ""} ORDER BY created_at ASC`,
    [dataId]
  );
}

/**
 * Writes the rows two bookings would fight over before anything is read: the calendar, the assigned
 * staff and the resources. Postgres queues the second transaction behind the first; DSQL fails the
 * loser with an OCC conflict that withRetry replays. Either way the clash check below sees the winner.
 */
async function lockForBooking(run: (sql: string, params: unknown[]) => Promise<unknown>, dataId: string, calendarId: string, a: Pick<OfferedSlot, "staffIds" | "resourceIds"> | null): Promise<void> {
  await run(`UPDATE calendars SET timezone = timezone WHERE id = $1 AND user_id = $2`, [calendarId, dataId]);
  for (const sid of [...(a?.staffIds ?? [])].sort()) await run(`UPDATE staff_profiles SET display_name = display_name WHERE id = $1 AND user_id = $2`, [sid, dataId]);
  for (const rid of [...(a?.resourceIds ?? [])].sort()) await run(`UPDATE resources SET name = name WHERE id = $1 AND user_id = $2`, [rid, dataId]);
}

/**
 * Group appointments: the first booking of a slot holds its staff member and resources. When it leaves
 * (cancelled or moved) they pass to another attendee of the same slot instead of being freed under them.
 */
async function handOverGroup(dataId: string, b: Pick<BookingRow, "id" | "booking_type_id" | "starts_at">): Promise<boolean> {
  if (!b.booking_type_id) return false;
  const cfg = await loadTypeConfig(dataId, b.booking_type_id);
  if (cfg.capacity <= 1) return false;
  const heir = await queryOne<{ id: string }>(`SELECT id FROM bookings WHERE user_id = $1 AND booking_type_id = $2 AND status = 'confirmed' AND starts_at = $3 AND id <> $4 ORDER BY created_at ASC LIMIT 1`, [dataId, b.booking_type_id, b.starts_at, b.id]);
  if (!heir) return false;
  await query(`UPDATE bookings SET staff_id = (SELECT staff_id FROM bookings WHERE id = $2 AND user_id = $1) WHERE user_id = $1 AND id = $3 AND staff_id IS NULL`, [dataId, b.id, heir.id]);
  await query(`UPDATE resource_allocations SET ref_id = $3 WHERE user_id = $1 AND ref_kind = 'booking' AND ref_id = $2`, [dataId, b.id, heir.id]);
  return true;
}

/** `quiet` leaves out the customer email and the team notice: cancelling a series sends one summary of each instead. */
export async function cancelBooking(dataId: string, id: string, reason?: string, opts: { quiet?: boolean } = {}): Promise<BookingRow | null> {
  const existing = await getBooking(dataId, id);
  if (!existing) return null;
  if (existing.status === "cancelled") return existing;
  await query(`UPDATE bookings SET status = 'cancelled', updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id]);
  if (!(await handOverGroup(dataId, existing))) await releaseAllocations(dataId, { kind: "booking", id });
  const updated = { ...existing, status: "cancelled" as const };
  const cal = await queryOne<{ timezone: string }>(`SELECT timezone FROM calendars WHERE id = $1`, [existing.calendar_id]);
  const when = fmtWhen(existing.starts_at, cal?.timezone ?? "UTC");
  try {
    if (existing.email && !opts.quiet) {
      const i18n = await getRecipientI18n(dataId, { contactId: existing.contact_id, email: existing.email });
      const reasonText = reason === CUSTOMER_CANCEL_REASON ? emailText("email.bookingCancelled.byCustomer", i18n.locale) : reason;
      const msg = renderEmail("bookingCancelled", i18n.locale, {
        name: existing.name,
        when: whenFor(existing.starts_at, cal?.timezone ?? "UTC", i18n),
        reasonLine: reasonText ? emailText("email.bookingCancelled.reasonLine", i18n.locale, { reason: reasonText }) : "",
      });
      await enqueueNotification(dataId, {
        channel: "email",
        recipient: existing.email,
        subject: msg.subject,
        body: msg.body,
        data: { bookingId: id, kind: "booking.cancelled", locale: i18n.locale },
      });
    }
    if (!opts.quiet) await enqueueNotification(dataId, {
      channel: "in_app",
      recipient: dataId,
      subject: `Booking cancelled: ${existing.name}`,
      body: `The appointment with ${existing.name} on ${when} was cancelled.`,
      data: { bookingId: id, kind: "booking.cancelled", category: "bookings", href: "/calendar" },
    });
  } catch (err) {
    console.error("[booking] notification enqueue failed:", err);
  }
  await emitEvent(dataId, {
    type: "booking.cancelled",
    entity: "booking",
    entityId: id,
    data: { name: existing.name, startsAt: existing.starts_at, reason: reason ?? null },
  });
  const { onBookingEnded } = await import("@/lib/payment-plans/deposits");
  await onBookingEnded(dataId, existing, reason === CUSTOMER_CANCEL_REASON || reason?.startsWith(PORTAL_CANCEL_REASON) ? "customer" : "business");
  return updated;
}

/** Cancel via the customer's plain token (public route). */
export async function cancelBookingByToken(token: string): Promise<BookingRow | null> {
  const row = await queryOne<{ id: string; user_id: string }>(
    `SELECT id, user_id FROM bookings WHERE cancel_token_hash = $1`,
    [hashCancelToken(token)]
  );
  if (!row) return null;
  return cancelBooking(row.user_id, row.id, CUSTOMER_CANCEL_REASON);
}

/** Reason recorded when the customer cancels with their token (localized in the email). */
const CUSTOMER_CANCEL_REASON = "Cancelled by the customer";
/** Prefix used by the client portal routes. */
const PORTAL_CANCEL_REASON = "Cancelled via client portal";

export async function setBookingStatus(dataId: string, id: string, status: "completed" | "no_show"): Promise<BookingRow | null> {
  const existing = await getBooking(dataId, id);
  if (!existing) return null;
  // Only an appointment that is still on can be ended: a cancelled one is not "done", and a finished one does not flip
  // to no-show (that would forfeit a deposit already applied to its invoice). Repeating the same outcome is harmless.
  if (existing.status !== "confirmed" && existing.status !== status) throw new BookingValidationError(`This appointment is ${existing.status.replace("_", " ")}, so it cannot be marked ${status.replace("_", " ")}.`);
  await query(`UPDATE bookings SET status = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id, status]);
  const deposits = await import("@/lib/payment-plans/deposits");
  if (status === "no_show") await deposits.onBookingEnded(dataId, existing, "no_show");
  else {
    const depositInvoice = await deposits.invoiceForBookingDeposit(dataId, id).catch((err: unknown) => {
      console.error("[booking] deposit invoice failed:", err);
      return null;
    });
    // The invoice a deposit drafts is this appointment's invoice: link it, so staff are not offered a second one.
    if (depositInvoice) await import("./booking-invoice").then((m) => m.linkDepositInvoice(dataId, id, depositInvoice)).catch(() => undefined);
  }
  return { ...existing, status };
}

/** Local wall-clock label used by tools and pages. */
export function describeInstant(iso: string, timezone: string): string {
  const p = zonedParts(new Date(iso), timezone);
  const hh = String(p.hour).padStart(2, "0");
  const mm = String(p.minute).padStart(2, "0");
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")} ${hh}:${mm} (${timezone})`;
}

/* ---------- reschedule ---------- */

export type RescheduleBy = "staff" | "contact" | "agent";

/** Thrown when a customer-initiated change falls inside the org's change window. */
export class BookingPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BookingPolicyError";
  }
}

export const DEFAULT_RESCHEDULE_HOURS = 24;

/** Hours before the start within which a customer can no longer move/cancel (`organizations.settings.booking_reschedule_hours`). */
export async function bookingChangeWindowHours(dataId: string): Promise<number> {
  const row = await queryOne<{ settings: string | null }>(`SELECT settings FROM organizations WHERE owner_user_id = $1`, [dataId]).catch(() => null);
  if (!row?.settings) return DEFAULT_RESCHEDULE_HOURS;
  try {
    const v = (JSON.parse(row.settings) as Record<string, unknown>).booking_reschedule_hours;
    const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
    return Number.isFinite(n) && n >= 0 && n <= 24 * 60 ? n : DEFAULT_RESCHEDULE_HOURS;
  } catch {
    return DEFAULT_RESCHEDULE_HOURS;
  }
}

/** A staff move onto blocked time, leave or off hours: it goes ahead only when sent again with `force`. */
export class BookingMoveWarning extends Error {
  constructor(public readonly warnings: MoveWarning[]) {
    super(warnings.map((w) => w.message).join(" "));
    this.name = "BookingMoveWarning";
  }
}

interface LinkedJob {
  id: string;
  number: string;
  status: string;
  scheduled_start: string | Date | null;
  scheduled_end: string | Date | null;
  assigned_staff_ids: string | null;
  resource_id: string | null;
}

/** Field jobs made from a booking, newest first. */
async function linkedJobs(dataId: string, bookingId: string): Promise<LinkedJob[]> {
  try {
    return await query<LinkedJob>(`SELECT id, number, status, scheduled_start, scheduled_end, assigned_staff_ids, resource_id FROM service_jobs WHERE user_id = $1 AND booking_id = $2 AND status <> 'cancelled' ORDER BY created_at DESC`, [dataId, bookingId]);
  } catch (err) {
    // A database without field jobs yet has none to move.
    if (isUndefinedColumn(err) || (err as { code?: unknown }).code === "42P01") return [];
    throw err;
  }
}

/**
 * Move a booking to a new start (duration preserved). Customers (`by: "contact"`) must be outside the
 * change window and land on an open slot (rules, min notice, horizon); staff/agents may override rules
 * but never double-book. Staff are asked first (BookingMoveWarning) about blocked time, leave and off
 * hours, and pass `force` to go ahead. `moveJob` moves the scheduled field job made from the booking to
 * the same start. Throws BookingConflictError (409) / BookingPolicyError / BookingValidationError.
 */
export async function rescheduleBooking(
  dataId: string,
  bookingId: string,
  startsAt: string | Date,
  by: RescheduleBy = "staff",
  opts: { windowHours?: number; now?: Date; force?: boolean; moveJob?: boolean; actor?: string | null; notify?: boolean; /** No customer email and no team notice (a series move sends one summary of each). */ quiet?: boolean } = {}
): Promise<BookingRow & { job_move?: JobMove | null }> {
  const existing = await getBooking(dataId, bookingId);
  if (!existing) throw new BookingValidationError("booking not found");
  if (existing.status !== "confirmed") throw new BookingValidationError("only confirmed bookings can be rescheduled");
  const start = new Date(startsAt);
  if (Number.isNaN(start.getTime())) throw new BookingValidationError("startsAt must be a valid date");
  const now = opts.now ?? new Date();
  const durationMs = Math.max(new Date(existing.ends_at).getTime() - new Date(existing.starts_at).getTime(), 5 * MS_PER_MIN);
  const end = new Date(start.getTime() + durationMs);

  if (by === "contact") {
    const hours = opts.windowHours ?? (await bookingChangeWindowHours(dataId));
    if (new Date(existing.starts_at).getTime() - now.getTime() < hours * 60 * MS_PER_MIN) {
      throw new BookingPolicyError(`Appointments can only be changed at least ${hours} hours in advance. Please contact us directly.`);
    }
  }

  const type = existing.booking_type_id ? await getBookingType(dataId, existing.booking_type_id) : null;
  const cal = await queryOne<CalendarRow>(`SELECT id, user_id, name, timezone, color, created_at FROM calendars WHERE id = $1 AND user_id = $2`, [existing.calendar_id, dataId]);
  if (!cal) throw new BookingValidationError("unknown calendar");
  const buffers = { before: type?.buffer_before ?? 0, after: type?.buffer_after ?? 0 };

  const loadBusy = async (q: (sql: string, p: unknown[]) => Promise<Array<{ starts_at: string; ends_at: string }>>, blocksOnly = false): Promise<Interval[]> => {
    const lo = new Date(start.getTime() - 24 * 60 * MS_PER_MIN).toISOString();
    const hi = new Date(end.getTime() + 24 * 60 * MS_PER_MIN).toISOString();
    const [b, k] = await Promise.all([
      blocksOnly ? Promise.resolve([]) : q(`SELECT starts_at, ends_at FROM bookings WHERE calendar_id = $1 AND status = 'confirmed' AND id <> $4 AND starts_at < $3 AND ends_at > $2`, [existing.calendar_id, lo, hi, existing.id]),
      q(`SELECT starts_at, ends_at FROM calendar_blocks WHERE calendar_id = $1 AND starts_at < $3 AND ends_at > $2`, [existing.calendar_id, lo, hi]),
    ]);
    return [...b, ...k].map((r) => ({ start: new Date(r.starts_at), end: new Date(r.ends_at) }));
  };

  // Customers/agents must also respect the owner's synced external (Google/Outlook) busy time; staff may override.
  const external = by !== "staff" ? await externalBusyIntervals(dataId, new Date(start.getTime() - 24 * 60 * MS_PER_MIN), new Date(end.getTime() + 24 * 60 * MS_PER_MIN)) : [];

  const typeCfg = type ? await loadTypeConfig(dataId, type.id) : null;
  const moving = new Date(existing.starts_at).getTime() !== start.getTime();
  const jobs = await linkedJobs(dataId, existing.id);
  const jobIds = jobs.map((j) => j.id);
  const job = opts.moveJob && by === "staff" && moving ? jobs.find((j) => j.status === "scheduled" && j.scheduled_start) : undefined;
  // The job keeps its own length and starts when the customer was told the visit starts.
  const jobSpan = job?.scheduled_start && job.scheduled_end ? new Date(job.scheduled_end).getTime() - new Date(job.scheduled_start).getTime() : durationMs;
  const jobEnd = new Date(start.getTime() + (jobSpan > 0 ? jobSpan : durationMs));

  /** Ask staff before going ahead. Called after the hard clash checks, so a yes is never followed by a refusal. */
  const askFirst = async (people: string[], checkBlocks: boolean) => {
    if (by !== "staff" || opts.force || !moving) return;
    const found: MoveWarning[] = [];
    if (checkBlocks) {
      const blocked = await query<{ id: string }>(`SELECT id FROM calendar_blocks WHERE calendar_id = $1 AND starts_at < $3 AND ends_at > $2 LIMIT 1`, [existing.calendar_id, start.toISOString(), end.toISOString()]);
      if (blocked.length > 0) found.push({ code: "blocked_time", message: "That time is blocked on the calendar." });
    }
    const jobStaff = job ? parseStringArray(job.assigned_staff_ids) : [];
    if (people.length > 0 || jobStaff.length > 0) {
      const rules = await listRules(existing.calendar_id);
      const exclude = { bookingId: existing.id, jobIds };
      found.push(...(await checkPeople(dataId, people, start, end, cal.timezone, rules, exclude)).warnings);
      if (job) {
        const onJob = await checkPeople(dataId, jobStaff, start, jobEnd, cal.timezone, rules, exclude);
        found.push(...onJob.warnings, ...onJob.busy.map((p): MoveWarning => ({ code: "job_clash", message: `Job ${job.number}: ${p.name} already has other work then.` })));
      }
    }
    if (job?.resource_id && (await resourceConflicts(dataId, [job.resource_id], start, jobEnd, { kind: "job", id: job.id })).length > 0) {
      found.push({ code: "job_clash", message: `Job ${job.number}: its vehicle or equipment is already in use then.` });
    }
    const warnings = found.filter((w, i) => found.findIndex((x) => x.message === w.message) === i);
    if (warnings.length > 0) throw new BookingMoveWarning(warnings);
  };

  if (by !== "staff") {
    const rules = await listRules(existing.calendar_id);
    // Staffed / resourced / group types clash per person and resource (checked below), not with the whole calendar.
    const busy = await loadBusy((s, p) => query<{ starts_at: string; ends_at: string }>(s, p), Boolean(typeCfg && isAdvanced(typeCfg)));
    const t = type ?? { duration_minutes: Math.round(durationMs / MS_PER_MIN), buffer_before: 0, buffer_after: 0, min_notice_minutes: 0, max_days_ahead: 365 };
    const slots = listSlots({ rules, existing: busy, blocks: [], busy: external, type: t, from: new Date(start.getTime() - 1), to: new Date(end.getTime() + 1), now, timezone: cal.timezone });
    if (!slots.includes(start.toISOString())) throw new BookingConflictError();
  }

  if (type && typeCfg && typeCfg.capacity > 1) {
    // Group appointments join (or open) the group at the new time; the old slot keeps its staff and resources while others remain in it.
    if (moving) {
      const target = await resolveAssignment(type, typeCfg, start, { excludeBookingId: existing.id, excludeJobIds: jobIds, ignoreRules: by === "staff", skipExternal: by === "staff", now });
      if (!target) throw new BookingConflictError();
      // Blocks, leave and shifts already refused a group move above; opening hours and the job are left to ask about.
      await askFirst(target.staffIds, false);
      await withRetry(() => transaction(async (client) => {
        await lockForBooking((q, v) => client.query(q, v), dataId, existing.calendar_id, target);
        const seats = await client.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM bookings WHERE user_id = $1 AND booking_type_id = $2 AND status = 'confirmed' AND starts_at = $3 AND id <> $4`, [dataId, type.id, start.toISOString(), existing.id]);
        const taken = Number(seats.rows[0]?.n ?? 0);
        // A group that opened there since we looked already holds its own staff; ours was resolved for an empty slot.
        if (taken >= typeCfg.capacity || (taken > 0 && target.staffIds.length + target.resourceIds.length > 0)) throw new BookingConflictError();
        await client.query(`UPDATE bookings SET starts_at = $3, ends_at = $4, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, existing.id, start.toISOString(), end.toISOString()]);
      }));
      await handOverGroup(dataId, existing);
      await query(`UPDATE bookings SET staff_id = $3 WHERE user_id = $1 AND id = $2`, [dataId, existing.id, target.staffIds[0] ?? null]);
      await setAllocations(dataId, { kind: "booking", id: existing.id }, [...target.resourceIds, ...target.staffIds.slice(1).map(staffAllocation)], start, end);
    }
  } else {
  // Scheduling 2.0 bookings keep their staff member and resources: both must be free at the new time.
  const assigned = await queryOne<{ staff_id: string | null }>(`SELECT staff_id FROM bookings WHERE user_id = $1 AND id = $2`, [dataId, existing.id]).catch(() => null);
  const held = await query<{ resource_id: string }>(`SELECT resource_id FROM resource_allocations WHERE user_id = $1 AND ref_kind = 'booking' AND ref_id = $2`, [dataId, existing.id]).catch(() => [] as Array<{ resource_id: string }>);
  const advanced = Boolean(assigned?.staff_id) || held.length > 0;
  // Everyone on the appointment: the named person, plus the others on a collective booking.
  const people = [...new Set([...(assigned?.staff_id ? [assigned.staff_id] : []), ...held.filter((h) => h.resource_id.startsWith(staffAllocation(""))).map((h) => h.resource_id.slice(staffAllocation("").length))])];
  if (by !== "staff") {
    if (people.length > 0 && (await staffConflicts(dataId, people, start, end, cal.timezone, { bookingId: existing.id, jobIds })).length > 0) throw new BookingConflictError();
  } else if ((await checkPeople(dataId, people, start, end, cal.timezone, [], { bookingId: existing.id, jobIds })).busy.length > 0) {
    // Read on its own: leave or an off day must not hide that the same person is also booked.
    throw new BookingConflictError();
  }
  if (held.length > 0 && (await resourceConflicts(dataId, held.map((h) => h.resource_id), start, end, { kind: "booking", id: existing.id })).length > 0) throw new BookingConflictError();
  if (by === "staff" && !advanced && wouldClash({ start, end }, await loadBusy((s, p) => query<{ starts_at: string; ends_at: string }>(s, p)), buffers)) throw new BookingConflictError();
  await askFirst(people, advanced);

  await withRetry(() => transaction(async (client) => {
    await lockForBooking((s, p) => client.query(s, p), dataId, existing.calendar_id, { staffIds: assigned?.staff_id ? [assigned.staff_id] : [], resourceIds: held.map((h) => h.resource_id) });
    const busy = advanced && by === "staff" ? [] : await loadBusy(async (s, p) => (await client.query<{ starts_at: string; ends_at: string }>(s, p)).rows, advanced);
    if (wouldClash({ start, end }, [...busy, ...external], buffers)) throw new BookingConflictError();
    await client.query(`UPDATE bookings SET starts_at = $3, ends_at = $4, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, existing.id, start.toISOString(), end.toISOString()]);
  }));

  if (held.length > 0) await moveAllocations(dataId, { kind: "booking", id: existing.id }, start, end);
  }
  let jobMove: JobMove | null = null;
  if (job) {
    // Moving the job in Dispatch terms resets its reminder, so the customer is reminded of the new time.
    try {
      const { scheduleJob } = await import("@/lib/scheduling/jobs");
      // `force`: its clashes were checked above and either found none or were accepted.
      await scheduleJob(dataId, job.id, { scheduled_start: start.toISOString(), scheduled_end: jobEnd.toISOString(), force: true }, opts.actor ?? null);
      jobMove = { id: job.id, number: job.number, moved: true };
    } catch (err) {
      console.error("[booking] job not moved:", err);
      jobMove = { id: job.id, number: job.number, moved: false, error: err instanceof Error && err.name === "JobError" ? err.message : undefined };
    }
  }
  const updated = (await getBooking(dataId, existing.id)) ?? { ...existing, starts_at: start.toISOString(), ends_at: end.toISOString() };
  const when = fmtWhen(updated.starts_at, cal.timezone);
  const label = type?.name ?? "appointment";
  try {
    if (existing.email && opts.notify !== false && !opts.quiet) {
      const i18n = await getRecipientI18n(dataId, { contactId: existing.contact_id, email: existing.email });
      const msg = renderEmail("bookingRescheduled", i18n.locale, {
        label: type?.name ?? emailText("email.bookingRescheduled.defaultLabel", i18n.locale),
        when: whenFor(updated.starts_at, cal.timezone, i18n),
        name: existing.name,
      });
      await enqueueNotification(dataId, {
        channel: "email",
        recipient: existing.email,
        subject: msg.subject,
        body: msg.body,
        data: { bookingId: existing.id, kind: "booking.rescheduled", locale: i18n.locale },
      });
    }
    if (!opts.quiet) await enqueueNotification(dataId, {
      channel: "in_app",
      recipient: dataId,
      subject: `Booking rescheduled: ${existing.name}`,
      body: `${existing.name} moved their ${label} to ${when} (${by}).`,
      data: { bookingId: existing.id, kind: "booking.rescheduled", category: "bookings", href: "/calendar" },
    });
  } catch (err) {
    console.error("[booking] notification enqueue failed:", err);
  }
  await emitEvent(dataId, {
    type: "booking.rescheduled",
    entity: "booking",
    entityId: existing.id,
    data: { name: existing.name, from: existing.starts_at, to: updated.starts_at, by },
  });
  return { ...updated, job_move: jobMove };
}
