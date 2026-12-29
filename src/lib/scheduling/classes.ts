import { createHash, randomBytes, randomUUID } from "crypto";
import { z } from "zod";
import { Timestamp } from "@/lib/validation/timestamp";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { emailText, renderEmail, renderSms } from "@/lib/i18n/email";
import type { I18nBundle } from "@/lib/i18n/public";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import { createInvoice } from "@/lib/money/invoices";
import { appOrigin } from "@/lib/share-tokens";
import { orgSlugFor } from "@/lib/memberships/plans";
import { findMembership, loadAccessRule, type MembershipCover } from "@/lib/memberships/class-access";
import { getBookingType, orgTimezone, upsertBookingContact, type BookingTypeRow } from "@/lib/calendar/booking";
import { loadTypeConfig, releaseAllocations, resourceConflicts, setAllocations, staffConflicts } from "./availability";
import { REFUND_CREDIT_SQL, consumeCredit, consumeCreditForEmail, refundCredit } from "./packs";
import { cancelDecision, type CancelActor } from "./cancel-rules";
import type { ClassPaymentStart, RosterPayment, SeatMoney } from "./class-payments";
import { seatTerms, type AccessRule } from "./class-access-pure";
import { WAITLIST_OFFER_MINUTES, planPromotions, type SeatStatus, type SessionStatus, type WaitlistStatus } from "./pure";
import { RECURRENCE_FREQS, generateOccurrences, validateRule, type RecurrenceRule } from "./recurrence";
import { CalendarDate } from "@/lib/validation/calendar-date";

/**
 * Classes & events: sessions with a fixed capacity, seat bookings, waitlists with timed offers,
 * attendance check-in. Seats are claimed with `UPDATE … WHERE booked_count < capacity RETURNING`,
 * so the last seat can only ever go to one of two concurrent requests.
 */

export class ClassError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 400) {
    super(message);
    this.name = "ClassError";
  }
}

export interface SessionRow {
  id: string;
  user_id: string;
  booking_type_id: string;
  starts_at: string;
  ends_at: string;
  staff_id: string | null;
  resource_id: string | null;
  capacity: number;
  booked_count: number;
  waitlist_count: number;
  status: SessionStatus;
  recurrence_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface SeatRow {
  id: string;
  user_id: string;
  session_id: string;
  contact_id: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  status: SeatStatus;
  pack_id: string | null;
  source: string;
  checked_in_at: string | null;
  fee_invoice_id: string | null;
  created_at: string;
  updated_at: string;
  /** Roster only: where the online payment for this place stands. */
  payment?: RosterPayment | null;
  /** After a cancellation: what happened to money paid online. */
  money?: SeatMoney | null;
}

export interface WaitlistRow {
  id: string;
  user_id: string;
  session_id: string | null;
  booking_type_id: string | null;
  window_from: string | null;
  window_to: string | null;
  contact_id: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  position: number;
  status: WaitlistStatus;
  offer_expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export const SESSION_COLS = "id, user_id, booking_type_id, starts_at, ends_at, staff_id, resource_id, capacity, booked_count, waitlist_count, status, recurrence_id, created_at, updated_at";
const SEAT_COLS = "id, user_id, session_id, contact_id, name, email, phone, status, pack_id, source, checked_in_at, fee_invoice_id, created_at, updated_at";
const WAIT_COLS = "id, user_id, session_id, booking_type_id, window_from, window_to, contact_id, name, email, phone, position, status, offer_expires_at, created_at, updated_at";

export const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
export const newToken = () => randomBytes(24).toString("base64url");

export function fmtWhen(iso: string | Date, timezone: string, i18n?: Pick<I18nBundle, "locale" | "tag">): string {
  try {
    return new Intl.DateTimeFormat(i18n && i18n.locale !== "en" ? i18n.tag : "en-US", { timeZone: timezone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(iso));
  } catch {
    return new Date(iso).toISOString();
  }
}

/* ---------- sessions ---------- */

export const SessionInputSchema = z
  .object({
    booking_type_id: z.string().min(1).max(100),
    starts_at: Timestamp,
    duration_minutes: z.number().int().min(5).max(1440).optional(),
    staff_id: z.string().max(100).nullable().optional(),
    resource_id: z.string().max(100).nullable().optional(),
    capacity: z.number().int().min(1).max(1000).optional(),
    /** Create even when the instructor / room is already taken. */
    force: z.boolean().optional(),
    /** Add the session to an existing repeating class, so everyone enrolled in it is seated. */
    recurrence_id: z.string().min(1).max(100).nullable().optional(),
  })
  .strict();
export type SessionInput = z.infer<typeof SessionInputSchema>;

export const RecurringSessionsSchema = z
  .object({
    booking_type_id: z.string().min(1).max(100),
    freq: z.enum(RECURRENCE_FREQS),
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    start_date: CalendarDate,
    start_minute: z.number().int().min(0).max(1439),
    duration_minutes: z.number().int().min(5).max(1440).optional(),
    until_date: CalendarDate.nullable().optional(),
    count: z.number().int().min(1).max(366).nullable().optional(),
    staff_id: z.string().max(100).nullable().optional(),
    resource_id: z.string().max(100).nullable().optional(),
    capacity: z.number().int().min(1).max(1000).optional(),
  })
  .strict();
export type RecurringSessionsInput = z.infer<typeof RecurringSessionsSchema>;

async function requireType(dataId: string, id: string): Promise<BookingTypeRow> {
  const t = await getBookingType(dataId, id);
  if (!t) throw new ClassError("not_found", "Booking type not found", 404);
  return t;
}

export async function calendarTimezone(dataId: string, type: BookingTypeRow): Promise<string> {
  const cal = await queryOne<{ timezone: string }>(`SELECT timezone FROM calendars WHERE id = $1 AND user_id = $2`, [type.calendar_id, dataId]).catch(() => null);
  return cal?.timezone ?? (await orgTimezone(dataId));
}

async function resourceCapacity(dataId: string, resourceId: string | null | undefined): Promise<number | null> {
  if (!resourceId) return null;
  const r = await queryOne<{ capacity: number; active: boolean }>(`SELECT capacity, active FROM resources WHERE user_id = $1 AND id = $2`, [dataId, resourceId]);
  if (!r) throw new ClassError("not_found", "Resource not found", 404);
  return Number(r.capacity) || null;
}

export async function getSession(dataId: string, id: string): Promise<SessionRow | null> {
  return queryOne<SessionRow>(`SELECT ${SESSION_COLS} FROM class_sessions WHERE user_id = $1 AND id = $2`, [dataId, id]);
}

export interface SessionConflict {
  kind: "staff" | "resource";
  id: string;
  reason: string;
}

async function sessionConflicts(dataId: string, timezone: string, staffId: string | null, resourceId: string | null, start: Date, end: Date, excludeSessionId?: string): Promise<SessionConflict[]> {
  const out: SessionConflict[] = [];
  if (staffId) for (const c of await staffConflicts(dataId, [staffId], start, end, timezone, { sessionId: excludeSessionId })) out.push({ kind: "staff", id: c.staff_id, reason: c.reason });
  if (resourceId) for (const id of await resourceConflicts(dataId, [resourceId], start, end, excludeSessionId ? { kind: "session", id: excludeSessionId } : null)) out.push({ kind: "resource", id, reason: "busy" });
  return out;
}

async function insertSession(dataId: string, type: BookingTypeRow, v: { start: Date; end: Date; staffId: string | null; resourceId: string | null; capacity: number; recurrenceId: string | null }): Promise<SessionRow> {
  const id = randomUUID();
  await query(
    `INSERT INTO class_sessions (id, user_id, booking_type_id, starts_at, ends_at, staff_id, resource_id, capacity, booked_count, waitlist_count, status, recurrence_id, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, 0, 'scheduled', $9, NOW(), NOW())`,
    [id, dataId, type.id, v.start.toISOString(), v.end.toISOString(), v.staffId, v.resourceId, v.capacity, v.recurrenceId]
  );
  if (v.resourceId) await setAllocations(dataId, { kind: "session", id }, [v.resourceId], v.start, v.end);
  const row = await getSession(dataId, id);
  if (!row) throw new Error("session insert failed");
  return row;
}

async function resolveCapacity(dataId: string, type: BookingTypeRow, requested: number | undefined, resourceId: string | null | undefined): Promise<number> {
  const [cfg, roomCap] = await Promise.all([loadTypeConfig(dataId, type.id), resourceCapacity(dataId, resourceId)]);
  const wanted = requested ?? (cfg.capacity > 1 ? cfg.capacity : roomCap ?? 10);
  // A room never seats more people than it holds.
  return roomCap ? Math.min(wanted, roomCap) : wanted;
}

export async function createSession(dataId: string, input: SessionInput): Promise<SessionRow> {
  const type = await requireType(dataId, input.booking_type_id);
  const start = new Date(input.starts_at);
  const end = new Date(start.getTime() + (input.duration_minutes ?? type.duration_minutes) * 60_000);
  const timezone = await calendarTimezone(dataId, type);
  const capacity = await resolveCapacity(dataId, type, input.capacity, input.resource_id);
  if (!input.force) {
    const conflicts = await sessionConflicts(dataId, timezone, input.staff_id ?? null, input.resource_id ?? null, start, end);
    if (conflicts.length > 0) throw new ClassError("conflict", `The ${conflicts[0].kind === "staff" ? "instructor" : "resource"} is not available at that time (${conflicts[0].reason.replace("_", " ")}).`, 409);
  }
  let recurrenceId: string | null = null;
  if (input.recurrence_id) {
    const rec = await queryOne<{ id: string; booking_type_id: string | null }>(`SELECT id, booking_type_id FROM recurrences WHERE user_id = $1 AND id = $2 AND kind = 'class' AND status = 'active'`, [dataId, input.recurrence_id]);
    if (!rec || rec.booking_type_id !== type.id) throw new ClassError("not_found", "That repeating class was not found for this booking type", 404);
    recurrenceId = rec.id;
  }
  const session = await insertSession(dataId, type, { start, end, staffId: input.staff_id ?? null, resourceId: input.resource_id ?? null, capacity, recurrenceId });
  if (recurrenceId) {
    // Everyone enrolled in the series is seated in the new session. A failure here never undoes the session.
    const { seatEnrolmentsInSession } = await import("./enrolments");
    await seatEnrolmentsInSession(dataId, session.id).catch((err) => console.error("[classes] enrolled seats for a new session failed:", err));
  }
  return session;
}

/** Generate a timetable from a recurrence rule. Occurrences whose instructor / room is taken are skipped and reported. */
export async function createRecurringSessions(dataId: string, input: RecurringSessionsInput): Promise<{ recurrenceId: string; created: SessionRow[]; skipped: Array<{ starts_at: string; reason: string }> }> {
  const type = await requireType(dataId, input.booking_type_id);
  const timezone = await calendarTimezone(dataId, type);
  const rule: RecurrenceRule = {
    freq: input.freq,
    weekdays: input.weekdays ?? [],
    startDate: input.start_date,
    startMinute: input.start_minute,
    durationMinutes: input.duration_minutes ?? type.duration_minutes,
    untilDate: input.until_date ?? null,
    count: input.count ?? null,
    timezone,
  };
  const invalid = validateRule(rule);
  if (invalid) throw new ClassError("invalid_rule", invalid);
  const capacity = await resolveCapacity(dataId, type, input.capacity, input.resource_id);
  const recurrenceId = randomUUID();
  await query(
    `INSERT INTO recurrences (id, user_id, kind, booking_type_id, contact_id, freq, weekdays, start_date, start_minute, duration_minutes, until_date, occurrence_count, timezone, staff_id, resource_id, capacity, status, created_at)
     VALUES ($1, $2, 'class', $3, NULL, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'active', NOW())`,
    [recurrenceId, dataId, type.id, rule.freq, JSON.stringify(rule.weekdays), rule.startDate, rule.startMinute, rule.durationMinutes, rule.untilDate, rule.count, timezone, input.staff_id ?? null, input.resource_id ?? null, capacity]
  );
  const created: SessionRow[] = [];
  const skipped: Array<{ starts_at: string; reason: string }> = [];
  for (const occ of generateOccurrences(rule)) {
    const conflicts = await sessionConflicts(dataId, timezone, input.staff_id ?? null, input.resource_id ?? null, occ.start, occ.end);
    if (conflicts.length > 0) {
      skipped.push({ starts_at: occ.start.toISOString(), reason: `${conflicts[0].kind} ${conflicts[0].reason}` });
      continue;
    }
    created.push(await insertSession(dataId, type, { start: occ.start, end: occ.end, staffId: input.staff_id ?? null, resourceId: input.resource_id ?? null, capacity, recurrenceId }));
  }
  return { recurrenceId, created, skipped };
}

export interface SessionView extends SessionRow {
  type_name: string;
  type_slug: string;
  price_minor: number | null;
  currency: string | null;
  staff_name: string | null;
  resource_name: string | null;
}

export async function listSessions(dataId: string, opts: { from?: Date | null; to?: Date | null; bookingTypeId?: string | null; status?: SessionStatus | null; limit?: number } = {}): Promise<SessionView[]> {
  const params: unknown[] = [dataId];
  let where = `s.user_id = $1`;
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where += ` AND ${sql.replace("?", `$${params.length}`)}`;
  };
  if (opts.from) add("s.starts_at >= ?", opts.from.toISOString());
  if (opts.to) add("s.starts_at < ?", opts.to.toISOString());
  if (opts.bookingTypeId) add("s.booking_type_id = ?", opts.bookingTypeId);
  if (opts.status) add("s.status = ?", opts.status);
  params.push(Math.min(Math.max(opts.limit ?? 200, 1), 500));
  const cols = SESSION_COLS.split(", ").map((c) => `s.${c}`).join(", ");
  return query<SessionView>(
    `SELECT ${cols}, t.name AS type_name, t.slug AS type_slug, t.price_minor, t.currency, st.display_name AS staff_name, r.name AS resource_name
       FROM class_sessions s
       JOIN booking_types t ON t.id = s.booking_type_id AND t.user_id = s.user_id
       LEFT JOIN staff_profiles st ON st.id = s.staff_id AND st.user_id = s.user_id
       LEFT JOIN resources r ON r.id = s.resource_id AND r.user_id = s.user_id
      WHERE ${where} ORDER BY s.starts_at ASC, s.id ASC LIMIT $${params.length}`,
    params
  );
}

export async function sessionRoster(dataId: string, sessionId: string): Promise<{ session: SessionRow; seats: SeatRow[]; waitlist: WaitlistRow[] } | null> {
  const session = await getSession(dataId, sessionId);
  if (!session) return null;
  const [seats, waitlist] = await Promise.all([
    query<SeatRow>(`SELECT ${SEAT_COLS} FROM class_bookings WHERE user_id = $1 AND session_id = $2 AND status <> 'cancelled' ORDER BY created_at ASC`, [dataId, sessionId]),
    query<WaitlistRow>(`SELECT ${WAIT_COLS} FROM waitlist_entries WHERE user_id = $1 AND session_id = $2 AND status IN ('waiting','offered') ORDER BY position ASC, created_at ASC`, [dataId, sessionId]),
  ]);
  const { paymentsForSession } = await import("./class-payments");
  const paid = await paymentsForSession(dataId, sessionId);
  return { session, seats: seats.map((s) => ({ ...s, payment: paid.get(s.id) ?? null })), waitlist };
}

/* ---------- seats ---------- */

export interface SeatInput {
  name: string;
  email?: string | null;
  phone?: string | null;
  contactId?: string | null;
  source: "manual" | "public" | "agent" | "waitlist" | "enrolment";
  /** Staff may seat someone without a credit on a pay-first class. */
  waivePayment?: boolean;
  /** Seated by a term or course enrolment: spends no credit, sends no per-session email. */
  enrolmentId?: string | null;
  quiet?: boolean;
  /** Public bookings: the address the visitor proved they can read. Without it no credit is looked at or spent. */
  provenEmail?: string | null;
}

export interface BookedSeat {
  seat: SeatRow;
  cancelToken: string;
  packId: string | null;
  contactCreated: boolean;
  /** The place is held until this is paid. */
  payment?: ClassPaymentStart;
}

async function releaseSeatCount(dataId: string, sessionId: string): Promise<void> {
  await withRetry(() => query(`UPDATE class_sessions SET booked_count = GREATEST(booked_count - 1, 0), updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, sessionId]));
}

async function assertContact(dataId: string, contactId: string): Promise<void> {
  const c = await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND id = $2`, [dataId, contactId]);
  if (!c) throw new ClassError("not_found", "Contact not found", 404);
}

/**
 * Whose prepaid credit a booking may spend. Staff (and agents acting with a staff approval) choose the
 * contact. A public form proves nothing, so it spends nothing unless the address was confirmed. A waitlist
 * offer proves the address its link went to: email, or the phone when the entry has no email.
 */
async function spendableCredit(dataId: string, input: SeatInput, contactId: string | null, bookingTypeId: string): Promise<string | null> {
  if (input.source === "enrolment") return null;
  if (input.source === "public") return input.provenEmail ? consumeCreditForEmail(dataId, input.provenEmail, bookingTypeId) : null;
  if (input.source === "waitlist") {
    const email = input.email?.trim().toLowerCase();
    if (email) return consumeCreditForEmail(dataId, email, bookingTypeId);
    if (!contactId || !input.phone) return null;
    const own = await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND id = $2 AND phone = $3`, [dataId, contactId, input.phone]);
    return own ? consumeCredit(dataId, contactId, bookingTypeId) : null;
  }
  return contactId ? consumeCredit(dataId, contactId, bookingTypeId) : null;
}

/**
 * The membership that counts for a booking, found under the same proof as a credit: staff choose the contact,
 * a public form proves nothing without a confirmed address, a waitlist offer proves the address it went to.
 */
async function memberCover(dataId: string, rule: AccessRule, input: SeatInput, contactId: string | null): Promise<MembershipCover | null> {
  if (rule.mode === "open" || input.source === "enrolment") return null;
  if (input.source === "public") return input.provenEmail ? findMembership(dataId, rule, { email: input.provenEmail }) : null;
  if (input.source === "waitlist") {
    const email = input.email?.trim().toLowerCase();
    if (email) return findMembership(dataId, rule, { email });
    if (!contactId || !input.phone) return null;
    const own = await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND id = $2 AND phone = $3`, [dataId, contactId, input.phone]);
    return own ? findMembership(dataId, rule, { contactId }) : null;
  }
  return contactId ? findMembership(dataId, rule, { contactId }) : null;
}

/**
 * Take one seat. Throws ClassError `full` (409) when the conditional update finds no seat,
 * `already_booked` (409) for a repeat booking, `payment_required` (402) on pay-first classes without a credit.
 * `heldByOffer` books into a seat reserved by this person's waitlist offer.
 *
 * A customer (public form or waitlist offer) booking a class with online payment, without a membership or a
 * credit that covers it, gets the seat held and `payment` to pay it with (see class-payments).
 */
export async function bookSeat(dataId: string, sessionId: string, input: SeatInput, opts: { heldByOffer?: boolean } = {}): Promise<BookedSeat> {
  const name = input.name?.trim();
  if (!name) throw new ClassError("invalid", "name is required");
  const session = await getSession(dataId, sessionId);
  if (!session) throw new ClassError("not_found", "Session not found", 404);
  if (session.status !== "scheduled") throw new ClassError("closed", "This session is not open for booking.", 409);
  // The public list only offers classes still to come; an old session id must not book one that already began.
  if (input.source === "public" && new Date(session.starts_at).getTime() <= Date.now()) throw new ClassError("closed", "This session is not open for booking.", 409);
  if (input.contactId && !opts.heldByOffer) await assertContact(dataId, input.contactId);
  const email = input.email?.trim().toLowerCase() || null;
  const online = (input.source === "public" || input.source === "waitlist") && !input.waivePayment;
  const payments = online ? await import("./class-payments") : null;
  // An unproven public form that leads to a payment page must answer the same for every address, so it does not
  // refuse a repeat one. If both get paid, the second payment goes back.
  const open = input.source === "public" && !input.provenEmail && payments ? Boolean(await payments.classPayPlan(dataId, session.booking_type_id)) : false;
  if (email && !open) {
    const dup = await queryOne<{ id: string }>(`SELECT id FROM class_bookings WHERE user_id = $1 AND session_id = $2 AND LOWER(email) = $3 AND status IN ('booked','attended')`, [dataId, sessionId, email]);
    if (dup) throw new ClassError("already_booked", "You already have a seat in this session.", 409);
  }

  // The seat: decided inside one statement. Live waitlist offers hold their seats unless this booking claims one.
  const claimed = await withRetry(() => query<{ id: string }>(
    opts.heldByOffer
      ? `UPDATE class_sessions SET booked_count = booked_count + 1, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'scheduled' AND booked_count < capacity RETURNING id`
      : `UPDATE class_sessions SET booked_count = booked_count + 1, updated_at = NOW()
          WHERE user_id = $1 AND id = $2 AND status = 'scheduled'
            AND booked_count + (SELECT COUNT(*) FROM waitlist_entries w WHERE w.user_id = $1 AND w.session_id = $2 AND w.status = 'offered' AND w.offer_expires_at > NOW()) < capacity
        RETURNING id`,
    [dataId, sessionId]
  ));
  if (!claimed[0]) throw new ClassError("full", "This session is full.", 409);

  let seated = false;
  try {
    const upserted = input.contactId ? null : await upsertBookingContact(dataId, { name, email, phone: input.phone ?? null });
    const contactId = input.contactId ?? upserted?.id ?? null;
    const cfg = await loadTypeConfig(dataId, session.booking_type_id);
    // Membership first, then a pack credit, then the class's own payment rule.
    const rule = await loadAccessRule(dataId, session.booking_type_id);
    const cover = await memberCover(dataId, rule, input, contactId);
    const terms = seatTerms(rule, Boolean(cover));
    if (!terms.allowed && !input.waivePayment) throw new ClassError("members_only", "This class is for members. Sign up for a membership to book it.", 403);
    const packId = terms.included ? null : await spendableCredit(dataId, input, contactId, session.booking_type_id);
    const plan = !packId && !terms.included && payments ? await payments.classPayPlan(dataId, session.booking_type_id, terms.discountBp, contactId) : null;
    if (!packId && !terms.included && !plan && cfg.requiresPayment && !input.waivePayment) throw new ClassError("payment_required", "This class needs a session pack. Buy a pack to book.", 402);

    const id = randomUUID();
    const cancelToken = newToken();
    try {
      await query(
        `INSERT INTO class_bookings (id, user_id, session_id, contact_id, name, email, phone, status, pack_id, cancel_token_hash, source, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'booked', $8, $9, $10, NOW(), NOW())`,
        [id, dataId, sessionId, contactId, name.slice(0, 200), email?.slice(0, 320) ?? null, input.phone?.trim().slice(0, 40) || null, packId, sha(cancelToken), input.source]
      );
      seated = true;
    } catch (err) {
      if (packId) await refundCredit(dataId, packId).catch(() => undefined);
      throw err;
    }
    if (terms.included || terms.discountBp > 0 || input.enrolmentId) {
      // What covered the seat, kept for the roster. The booking stands even if this note cannot be written.
      await query(`UPDATE class_bookings SET subscription_id = $3, member_discount_bp = $4, enrolment_id = $5 WHERE user_id = $1 AND id = $2`, [dataId, id, cover?.subscriptionId ?? null, terms.discountBp > 0 ? terms.discountBp : null, input.enrolmentId ?? null]).catch((err) => console.error("[classes] seat note failed:", err));
    }
    // The session was cancelled between the claim and the insert: its attendees were already told and refunded.
    const still = await getSession(dataId, sessionId);
    if (still?.status === "cancelled") {
      await cancelSeat(dataId, id, "Session cancelled", { actor: "system" });
      throw new ClassError("closed", "This session is not open for booking.", 409);
    }
    const seat = await queryOne<SeatRow>(`SELECT ${SEAT_COLS} FROM class_bookings WHERE id = $1`, [id]);
    if (!seat) throw new Error("seat insert failed");

    let payment: ClassPaymentStart | undefined;
    if (plan && payments) {
      try {
        payment = await payments.holdSeatForPayment(dataId, session, id, plan, cancelToken);
      } catch (err) {
        await cancelSeat(dataId, id, "The payment could not be started", { actor: "system" });
        throw err;
      }
      // The address already had a place: its owner is told by email, never on the page.
      if (open && email && (await queryOne(`SELECT id FROM class_bookings WHERE user_id = $1 AND session_id = $2 AND LOWER(email) = $3 AND status = 'booked' AND id <> $4 LIMIT 1`, [dataId, sessionId, email, id]))) {
        await resendSeatEmail(dataId, sessionId, email).catch((err) => console.error("[classes] booking email failed:", err));
      }
    } else if (seat.email && !input.quiet) {
      await emailSeat(dataId, session, seat, cancelToken, { creditUsed: Boolean(packId), offerCredit: input.source === "public" && !terms.included });
    }
    await emitEvent(dataId, { type: "class.booked", entity: "class_booking", entityId: id, data: { sessionId, bookingTypeId: session.booking_type_id, name: seat.name, contactId, packId, source: input.source, membership: terms.included, memberDiscountBp: terms.discountBp, awaitingPayment: Boolean(payment) } });
    return { seat, cancelToken, packId, contactCreated: upserted?.created ?? false, ...(payment ? { payment } : {}) };
  } catch (err) {
    // Once the seat row exists it owns the count (and its credit): a failed email or event must not free it.
    if (!seated) await releaseSeatCount(dataId, sessionId).catch(() => undefined);
    throw err;
  }
}

/** The booking confirmation, with the link that cancels the seat. Never throws: the seat stands without it. */
async function emailSeat(dataId: string, session: SessionRow, seat: SeatRow, cancelToken: string, opts: { creditUsed: boolean; offerCredit: boolean }): Promise<void> {
  if (!seat.email) return;
  try {
    const type = await getBookingType(dataId, session.booking_type_id);
    const timezone = type ? await calendarTimezone(dataId, type) : "UTC";
    const i18n = await getRecipientI18n(dataId, { email: seat.email });
    const when = fmtWhen(session.starts_at, timezone, i18n);
    let creditLine = "";
    if (opts.creditUsed) creditLine = emailText("email.classBooked.creditUsed", i18n.locale);
    else if (opts.offerCredit) {
      const { creditLinkForSeat } = await import("./confirmations");
      const url = await creditLinkForSeat(dataId, session, seat.id, { name: seat.name, email: seat.email, phone: seat.phone }).catch(() => null);
      if (url) creditLine = emailText("email.classBooked.creditOffer", i18n.locale, { url });
    }
    const cancelUrl = `${appOrigin()}/book/cancel/${cancelToken}?kind=class`;
    const subject = emailText("email.classBooked.subject", i18n.locale, { class: type?.name ?? emailText("email.class.name", i18n.locale), when });
    const body = emailText("email.classBooked.body", i18n.locale, { name: seat.name, class: type?.name ?? emailText("email.class.nameInline", i18n.locale), when, creditLine, url: cancelUrl });
    await enqueueNotification(dataId, { channel: "email", recipient: seat.email, subject, body, data: { classBookingId: seat.id, sessionId: session.id, kind: "class.confirmation" } });
  } catch (err) {
    console.error("[classes] notify failed:", err);
  }
}

/**
 * The public form was sent again for an address that already holds a seat. The form must not say so, so the
 * address gets its booking email again, with a new cancel link (only a hash of the old one is kept).
 * `roomForOthers` is whether someone without a seat could still have booked, so the form can answer as it would to them.
 */
export async function resendSeatEmail(dataId: string, sessionId: string, address: string): Promise<{ roomForOthers: boolean }> {
  const session = await getSession(dataId, sessionId);
  if (!session) throw new ClassError("not_found", "Session not found", 404);
  const held = await queryOne<{ n: string | number }>(`SELECT COUNT(*) AS n FROM waitlist_entries WHERE user_id = $1 AND session_id = $2 AND status = 'offered' AND offer_expires_at > NOW()`, [dataId, sessionId]);
  const roomForOthers = Number(session.booked_count) + Number(held?.n ?? 0) < Number(session.capacity);
  const seat = await queryOne<SeatRow>(`SELECT ${SEAT_COLS} FROM class_bookings WHERE user_id = $1 AND session_id = $2 AND LOWER(email) = $3 AND status = 'booked' ORDER BY created_at ASC LIMIT 1`, [dataId, sessionId, address.trim().toLowerCase()]);
  if (seat) {
    // A place still waiting for its money gets its pay link again, not a confirmation.
    const { paymentLinkForSeat } = await import("./class-payments");
    const link = await paymentLinkForSeat(dataId, seat.id).catch(() => null);
    if (link) {
      const i18n = await getRecipientI18n(dataId, { email: seat.email ?? address });
      const type = await getBookingType(dataId, session.booking_type_id);
      const when = fmtWhen(session.starts_at, type ? await calendarTimezone(dataId, type) : "UTC", i18n);
      const vars = { name: seat.name, class: type?.name ?? emailText("email.class.nameInline", i18n.locale), when, url: link.url };
      await enqueueNotification(dataId, { channel: "email", recipient: seat.email ?? address, subject: emailText("email.classHold.subject", i18n.locale, vars), body: emailText("email.classHold.again", i18n.locale, vars), data: { classBookingId: seat.id, sessionId, kind: "class.classHold", locale: i18n.locale } });
      return { roomForOthers };
    }
    const cancelToken = newToken();
    await query(`UPDATE class_bookings SET cancel_token_hash = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, seat.id, sha(cancelToken)]);
    await emailSeat(dataId, session, seat, cancelToken, { creditUsed: Boolean(seat.pack_id), offerCredit: false });
  }
  return { roomForOthers };
}

/**
 * Cancel a seat and offer the freed seat to the waitlist. The one cancel path: the customer's link passes
 * `actor: "customer"`, staff and the assistant pass nothing (staff), a failed booking passes "system".
 * Once the class has started the credit is not given back unless staff gave a reason; see `cancelDecision`.
 */
export async function cancelSeat(dataId: string, seatId: string, reason?: string | null, opts: { actor?: CancelActor; now?: Date } = {}): Promise<SeatRow | null> {
  const actor = opts.actor ?? "staff";
  const now = opts.now ?? new Date();
  const facts = await queryOne<{ status: string; starts_at: string | Date; session_status: string }>(
    `SELECT b.status, s.starts_at, s.status AS session_status FROM class_bookings b JOIN class_sessions s ON s.id = b.session_id AND s.user_id = b.user_id WHERE b.user_id = $1 AND b.id = $2`,
    [dataId, seatId]
  );
  if (!facts) return null;
  const decision = cancelDecision({ actor, seatStatus: facts.status, sessionStatus: facts.session_status, startsAt: facts.starts_at, now, reason });
  if (!decision.ok) throw new ClassError(decision.code, decision.message, decision.status);
  if (decision.noop) return queryOne<SeatRow>(`SELECT ${SEAT_COLS} FROM class_bookings WHERE user_id = $1 AND id = $2`, [dataId, seatId]);
  // Seat, count and credit move together, so a cancelled seat gives its credit back at most once.
  let freed: SeatRow | null = null;
  await withRetry(() =>
    transaction(async (client) => {
      freed = null;
      // For the customer the start time is decided inside the update too, so a class that starts meanwhile is not cancelled.
      const guard = actor === "customer" ? ` AND EXISTS (SELECT 1 FROM class_sessions s WHERE s.user_id = $1 AND s.id = class_bookings.session_id AND s.status = 'scheduled' AND s.starts_at > $3)` : "";
      const r = await client.query<SeatRow>(`UPDATE class_bookings SET status = 'cancelled', updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'booked'${guard} RETURNING ${SEAT_COLS}`, actor === "customer" ? [dataId, seatId, now.toISOString()] : [dataId, seatId]);
      const row = r.rows[0];
      if (!row) return;
      await client.query(`UPDATE class_sessions SET booked_count = GREATEST(booked_count - 1, 0), updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, row.session_id]);
      if (row.pack_id && decision.refundCredit) await client.query(REFUND_CREDIT_SQL, [dataId, row.pack_id]);
      freed = row;
    })
  );
  const seat = freed as SeatRow | null;
  if (!seat) {
    const now2 = await queryOne<SeatRow>(`SELECT ${SEAT_COLS} FROM class_bookings WHERE user_id = $1 AND id = $2`, [dataId, seatId]);
    if (actor === "customer" && now2?.status === "booked") throw new ClassError("class_started", "This class has already started, so the booking can no longer be cancelled online. Please contact the organiser.", 409);
    return now2;
  }
  const money = await settleMoney(dataId, seat.id, { actor, mayRefund: decision.refundCredit, startsAt: new Date(facts.starts_at), now });
  await emitEvent(dataId, { type: "class.cancelled", entity: "class_booking", entityId: seat.id, data: { sessionId: seat.session_id, name: seat.name, reason: reason ?? null, by: actor, creditReturned: Boolean(seat.pack_id && decision.refundCredit) } });
  await promoteWaitlist(dataId, seat.session_id).catch((err) => console.error("[classes] waitlist promotion failed:", err));
  return money ? { ...seat, money } : seat;
}

/** Money paid online for a cancelled seat. The cancellation stands whatever happens here. */
async function settleMoney(dataId: string, seatId: string, o: { actor: CancelActor; mayRefund: boolean; startsAt: Date; now: Date }): Promise<SeatMoney | null> {
  try {
    const { settleCancelledSeat } = await import("./class-payments");
    return await settleCancelledSeat(dataId, seatId, o);
  } catch (err) {
    console.error(`[classes] payment of cancelled seat ${seatId} not settled:`, err);
    return null;
  }
}

export async function cancelSeatByToken(token: string): Promise<SeatRow | null> {
  const row = await queryOne<{ id: string; user_id: string }>(`SELECT id, user_id FROM class_bookings WHERE cancel_token_hash = $1`, [sha(token)]);
  return row ? cancelSeat(row.user_id, row.id, "Cancelled by the customer", { actor: "customer" }) : null;
}

/** Which class and when, for the page behind a cancel link: the person should see what they are about to give up. */
export async function classSeatByToken(token: string, i18n?: Pick<I18nBundle, "locale" | "tag">): Promise<{ name: string; when: string } | null> {
  if (!token || token.length > 128) return null;
  const row = await queryOne<{ user_id: string; booking_type_id: string | null; starts_at: string | Date }>(
    `SELECT b.user_id, s.booking_type_id, s.starts_at FROM class_bookings b JOIN class_sessions s ON s.id = b.session_id AND s.user_id = b.user_id WHERE b.cancel_token_hash = $1 AND b.status = 'booked'`,
    [sha(token)]
  );
  if (!row) return null;
  const type = await queryOne<{ name: string; calendar_id: string }>(`SELECT name, calendar_id FROM booking_types WHERE id = $1 AND user_id = $2`, [row.booking_type_id, row.user_id]);
  if (!type) return null;
  const cal = await queryOne<{ timezone: string }>(`SELECT timezone FROM calendars WHERE id = $1 AND user_id = $2`, [type.calendar_id, row.user_id]);
  return { name: type.name, when: fmtWhen(row.starts_at, cal?.timezone ?? "UTC", i18n) };
}

/** Cancel a whole session: every seat is cancelled (credits refunded) and attendees are told. */
export async function cancelSession(dataId: string, sessionId: string, reason?: string | null): Promise<SessionRow | null> {
  const rows = await query<SessionRow>(`UPDATE class_sessions SET status = 'cancelled', updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'scheduled' RETURNING ${SESSION_COLS}`, [dataId, sessionId]);
  const session = rows[0];
  if (!session) return getSession(dataId, sessionId);
  await releaseAllocations(dataId, { kind: "session", id: sessionId });
  let seats: SeatRow[] = [];
  await withRetry(() =>
    transaction(async (client) => {
      const r = await client.query<SeatRow>(`UPDATE class_bookings SET status = 'cancelled', updated_at = NOW() WHERE user_id = $1 AND session_id = $2 AND status = 'booked' RETURNING ${SEAT_COLS}`, [dataId, sessionId]);
      seats = r.rows;
      for (const seat of seats) if (seat.pack_id) await client.query(REFUND_CREDIT_SQL, [dataId, seat.pack_id]);
    })
  );
  await query(`UPDATE waitlist_entries SET status = 'cancelled', updated_at = NOW() WHERE user_id = $1 AND session_id = $2 AND status IN ('waiting','offered')`, [dataId, sessionId]);
  await query(`UPDATE class_sessions SET booked_count = 0, waitlist_count = 0 WHERE user_id = $1 AND id = $2`, [dataId, sessionId]);
  const type = await getBookingType(dataId, session.booking_type_id);
  const timezone = type ? await calendarTimezone(dataId, type) : "UTC";
  // The business cancelled: whatever was paid online goes back.
  for (const seat of seats) await settleMoney(dataId, seat.id, { actor: "system", mayRefund: true, startsAt: new Date(session.starts_at), now: new Date() });
  for (const seat of seats) {
    if (!seat.email) continue;
    const i18n = await getRecipientI18n(dataId, { contactId: seat.contact_id, email: seat.email });
    const vars = {
      name: seat.name,
      when: fmtWhen(session.starts_at, timezone, i18n),
      reasonLine: reason ? emailText("email.classCancelled.reasonLine", i18n.locale, { reason }) : "",
      creditLine: seat.pack_id ? emailText("email.classCancelled.creditLine", i18n.locale) : "",
    };
    await enqueueNotification(dataId, {
      channel: "email",
      recipient: seat.email,
      subject: renderEmail("classCancelled", i18n.locale, { ...vars, class: type?.name ?? emailText("email.class.name", i18n.locale) }).subject,
      body: renderEmail("classCancelled", i18n.locale, { ...vars, class: type?.name ?? emailText("email.classCancelled.fallback", i18n.locale) }).body,
      data: { sessionId, kind: "class.session_cancelled", locale: i18n.locale },
    }).catch(() => undefined);
  }
  return { ...session, booked_count: 0, waitlist_count: 0 };
}

/* ---------- waitlist ---------- */

export interface WaitlistInput {
  sessionId?: string | null;
  bookingTypeId?: string | null;
  windowFrom?: string | null;
  windowTo?: string | null;
  name: string;
  email?: string | null;
  phone?: string | null;
  contactId?: string | null;
}

async function syncWaitlistCount(dataId: string, sessionId: string): Promise<void> {
  await query(
    `UPDATE class_sessions SET waitlist_count = (SELECT COUNT(*) FROM waitlist_entries w WHERE w.user_id = $1 AND w.session_id = $2 AND w.status IN ('waiting','offered')), updated_at = NOW() WHERE user_id = $1 AND id = $2`,
    [dataId, sessionId]
  );
}

/** Join the waitlist for a session (or for a booking type over a date window). */
export async function joinWaitlist(dataId: string, input: WaitlistInput): Promise<WaitlistRow> {
  const name = input.name?.trim();
  if (!name) throw new ClassError("invalid", "name is required");
  const email = input.email?.trim().toLowerCase() || null;
  const phone = input.phone?.trim() || null;
  if (!email && !phone) throw new ClassError("invalid", "an email or phone number is required");
  let typeId = input.bookingTypeId ?? null;
  if (input.sessionId) {
    const session = await getSession(dataId, input.sessionId);
    if (!session) throw new ClassError("not_found", "Session not found", 404);
    if (session.status !== "scheduled") throw new ClassError("closed", "This session is not open.", 409);
    typeId = session.booking_type_id;
    if (email) {
      const dup = await queryOne<WaitlistRow>(`SELECT ${WAIT_COLS} FROM waitlist_entries WHERE user_id = $1 AND session_id = $2 AND LOWER(email) = $3 AND status IN ('waiting','offered')`, [dataId, input.sessionId, email]);
      if (dup) return dup;
    }
  } else if (!typeId) {
    throw new ClassError("invalid", "sessionId or bookingTypeId is required");
  } else if (!(await getBookingType(dataId, typeId))) {
    throw new ClassError("not_found", "Booking type not found", 404);
  }
  if (input.contactId) await assertContact(dataId, input.contactId);
  const upserted = input.contactId ? null : await upsertBookingContact(dataId, { name, email, phone });
  const id = randomUUID();
  // Position is computed in the INSERT so concurrent joins cannot both read the same tail.
  await query(
    `INSERT INTO waitlist_entries (id, user_id, session_id, booking_type_id, window_from, window_to, contact_id, name, email, phone, position, status, created_at, updated_at)
     SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
            COALESCE((SELECT MAX(position) FROM waitlist_entries w WHERE w.user_id = $2 AND ((($3::text IS NOT NULL) AND w.session_id = $3) OR (($3::text IS NULL) AND w.session_id IS NULL AND w.booking_type_id = $4))), 0) + 1,
            'waiting', NOW(), NOW()`,
    [id, dataId, input.sessionId ?? null, typeId, input.windowFrom ?? null, input.windowTo ?? null, input.contactId ?? upserted?.id ?? null, name.slice(0, 200), email, phone]
  );
  if (input.sessionId) await syncWaitlistCount(dataId, input.sessionId);
  const row = await queryOne<WaitlistRow>(`SELECT ${WAIT_COLS} FROM waitlist_entries WHERE id = $1`, [id]);
  if (!row) throw new Error("waitlist insert failed");
  await emitEvent(dataId, { type: "waitlist.joined", entity: "waitlist_entry", entityId: id, data: { sessionId: input.sessionId ?? null, bookingTypeId: typeId, position: row.position, name: row.name } });
  // A seat may already be free (e.g. the session reopened); offer straight away.
  if (input.sessionId) await promoteWaitlist(dataId, input.sessionId).catch(() => undefined);
  return (await queryOne<WaitlistRow>(`SELECT ${WAIT_COLS} FROM waitlist_entries WHERE id = $1`, [id])) ?? row;
}

export async function offerMinutes(dataId: string): Promise<number> {
  const row = await queryOne<{ settings: string | null }>(`SELECT settings FROM organizations WHERE owner_user_id = $1`, [dataId]).catch(() => null);
  try {
    const v = row?.settings ? (JSON.parse(row.settings) as Record<string, unknown>).waitlist_offer_minutes : null;
    const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
    if (Number.isFinite(n) && n >= 5 && n <= 7 * 24 * 60) return Math.floor(n);
  } catch {
    // default below
  }
  return WAITLIST_OFFER_MINUTES;
}

/**
 * Offer free seats to the next people in line. Expired offers are closed first, so their seats roll
 * on to the next person. Each offer is claimed with a conditional UPDATE and carries a fresh token.
 */
export async function promoteWaitlist(dataId: string, sessionId: string, now = new Date()): Promise<{ offered: string[]; expired: string[] }> {
  const session = await getSession(dataId, sessionId);
  if (!session || session.status !== "scheduled" || new Date(session.starts_at).getTime() <= now.getTime()) return { offered: [], expired: [] };
  let entries = await query<WaitlistRow>(`SELECT ${WAIT_COLS} FROM waitlist_entries WHERE user_id = $1 AND session_id = $2 AND status IN ('waiting','offered')`, [dataId, sessionId]);
  entries = await offerable(dataId, session.booking_type_id, entries);
  const plan = planPromotions(entries, session.capacity, session.booked_count, now);
  const expired: string[] = [];
  for (const id of plan.expire) {
    const hit = await query<{ id: string }>(`UPDATE waitlist_entries SET status = 'expired', token_hash = NULL, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'offered' RETURNING id`, [dataId, id]);
    if (hit[0]) expired.push(id);
  }
  const offered: string[] = [];
  if (plan.offer.length > 0) {
    const minutes = await offerMinutes(dataId);
    const type = await getBookingType(dataId, session.booking_type_id);
    const timezone = type ? await calendarTimezone(dataId, type) : "UTC";
    const slug = await orgSlugFor(dataId);
    for (const id of plan.offer) {
      const token = newToken();
      // Never hold a seat past the start of the class.
      const expires = new Date(Math.min(now.getTime() + minutes * 60_000, new Date(session.starts_at).getTime()));
      const hit = await query<WaitlistRow>(
        `UPDATE waitlist_entries SET status = 'offered', token_hash = $3, offer_expires_at = $4, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'waiting' RETURNING ${WAIT_COLS}`,
        [dataId, id, sha(token), expires.toISOString()]
      );
      const entry = hit[0];
      if (!entry) continue;
      offered.push(id);
      const link = `${appOrigin()}/book/${slug ?? "org"}/classes?claim=${token}`;
      const i18n = await getRecipientI18n(dataId, { contactId: entry.contact_id, email: entry.email });
      const vars = { name: entry.name, when: fmtWhen(session.starts_at, timezone, i18n), minutes, url: link };
      const inline = type?.name ?? emailText("email.class.nameInline", i18n.locale);
      if (entry.email) {
        const subject = renderEmail("waitlistOffer", i18n.locale, { ...vars, class: type?.name ?? emailText("email.class.name", i18n.locale) }).subject;
        const body = renderEmail("waitlistOffer", i18n.locale, { ...vars, class: inline }).body;
        await enqueueNotification(dataId, { channel: "email", recipient: entry.email, subject, body, data: { waitlistEntryId: id, sessionId, kind: "waitlist.offer", locale: i18n.locale } }).catch(() => undefined);
      }
      // The link can spend a prepaid credit, so a text only goes to a number that is already this contact's own.
      if (entry.phone && (await phoneIsContacts(dataId, entry))) {
        await enqueueNotification(dataId, { channel: "sms", recipient: entry.phone, body: renderSms("waitlistOffer", i18n.locale, { ...vars, class: inline }), data: { waitlistEntryId: id, sessionId, kind: "waitlist.offer", locale: i18n.locale } }).catch(() => undefined);
      }
      await emitEvent(dataId, { type: "waitlist.offered", entity: "waitlist_entry", entityId: id, data: { sessionId, name: entry.name, expiresAt: expires.toISOString() } });
    }
  }
  if (offered.length > 0 || expired.length > 0) await syncWaitlistCount(dataId, sessionId);
  return { offered, expired };
}

/**
 * On a members-only class a non-member cannot take the seat, so offering it would only hold the seat away from
 * members until the offer ran out. They stay on the list and are offered one once they have a membership.
 */
async function offerable(dataId: string, bookingTypeId: string, entries: WaitlistRow[]): Promise<WaitlistRow[]> {
  if (!entries.some((e) => e.status === "waiting")) return entries;
  const rule = await loadAccessRule(dataId, bookingTypeId);
  if (rule.mode !== "members_only") return entries;
  const out: WaitlistRow[] = [];
  for (const e of entries) {
    if (e.status !== "waiting" || (await memberCover(dataId, rule, { name: e.name, email: e.email, phone: e.phone, source: "waitlist" }, e.contact_id))) out.push(e);
  }
  return out;
}

/** True when the entry's number is the one on its contact (or no email was given, so nothing but the number identifies them). */
async function phoneIsContacts(dataId: string, entry: WaitlistRow): Promise<boolean> {
  if (!entry.email) return true;
  if (!entry.contact_id) return false;
  return Boolean(await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND id = $2 AND phone = $3 AND LOWER(email) = $4`, [dataId, entry.contact_id, entry.phone, entry.email.toLowerCase()]));
}

export interface OfferView {
  entry: WaitlistRow;
  session: SessionRow;
  typeName: string;
  timezone: string;
}

/** Look up a live offer by its plain token. `expired` when the window has passed. */
export async function getOffer(token: string, now = new Date()): Promise<{ state: "ok"; offer: OfferView } | { state: "expired" | "not_found" }> {
  const entry = await queryOne<WaitlistRow>(`SELECT ${WAIT_COLS} FROM waitlist_entries WHERE token_hash = $1`, [sha(token)]);
  if (!entry || !entry.session_id) return { state: "not_found" };
  if (entry.status !== "offered" || !entry.offer_expires_at || new Date(entry.offer_expires_at).getTime() <= now.getTime()) return { state: "expired" };
  const session = await getSession(entry.user_id, entry.session_id);
  if (!session || session.status !== "scheduled") return { state: "expired" };
  const type = await getBookingType(entry.user_id, session.booking_type_id);
  return { state: "ok", offer: { entry, session, typeName: type?.name ?? "Class", timezone: type ? await calendarTimezone(entry.user_id, type) : "UTC" } };
}

/** Claim an offered seat. The offer is consumed by a conditional UPDATE, so a link works once. */
export async function claimOffer(token: string, now = new Date()): Promise<BookedSeat> {
  const found = await getOffer(token, now);
  if (found.state !== "ok") {
    if (found.state === "not_found") throw new ClassError("not_found", "This offer link is not valid.", 404);
    throw new ClassError("expired", "This offer has expired and the seat went to the next person.", 410);
  }
  const { entry, session } = found.offer;
  const dataId = entry.user_id;
  const hit = await query<{ id: string }>(
    `UPDATE waitlist_entries SET status = 'claimed', token_hash = NULL, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'offered' AND offer_expires_at > $3 RETURNING id`,
    [dataId, entry.id, now.toISOString()]
  );
  if (!hit[0]) throw new ClassError("expired", "This offer has expired and the seat went to the next person.", 410);
  try {
    const booked = await bookSeat(dataId, session.id, { name: entry.name, email: entry.email, phone: entry.phone, contactId: entry.contact_id, source: "waitlist" }, { heldByOffer: true });
    await syncWaitlistCount(dataId, session.id);
    await emitEvent(dataId, { type: "waitlist.claimed", entity: "waitlist_entry", entityId: entry.id, data: { sessionId: session.id, classBookingId: booked.seat.id, name: entry.name } });
    return booked;
  } catch (err) {
    // Could not seat them (e.g. pay-first class without a credit): put the offer back so the link still works.
    await query(`UPDATE waitlist_entries SET status = 'offered', token_hash = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'claimed'`, [dataId, entry.id, sha(token)]).catch(() => undefined);
    throw err;
  }
}

export async function leaveWaitlist(dataId: string, entryId: string): Promise<boolean> {
  const hit = await query<{ session_id: string | null }>(`UPDATE waitlist_entries SET status = 'cancelled', token_hash = NULL, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status IN ('waiting','offered') RETURNING session_id`, [dataId, entryId]);
  if (!hit[0]) return false;
  if (hit[0].session_id) {
    await syncWaitlistCount(dataId, hit[0].session_id);
    await promoteWaitlist(dataId, hit[0].session_id).catch(() => undefined);
  }
  return true;
}

/** Cron hook: close offers whose window passed and offer those seats to the next in line. Bounded per tick. */
export async function expireWaitlistOffers(now = new Date(), limit = 200): Promise<{ expired: number; offered: number }> {
  const due = await query<{ user_id: string; session_id: string }>(
    `SELECT DISTINCT user_id, session_id FROM waitlist_entries WHERE status = 'offered' AND offer_expires_at <= $1 AND session_id IS NOT NULL LIMIT $2`,
    [now.toISOString(), Math.min(Math.max(limit, 1), 1000)]
  );
  let expired = 0;
  let offered = 0;
  for (const d of due) {
    try {
      const r = await promoteWaitlist(d.user_id, d.session_id, now);
      expired += r.expired.length;
      offered += r.offered.length;
      if (r.expired.length === 0) {
        // The session is over or closed: promotion did nothing, so close the stale offers directly.
        const closed = await query<{ id: string }>(`UPDATE waitlist_entries SET status = 'expired', token_hash = NULL, updated_at = NOW() WHERE user_id = $1 AND session_id = $2 AND status = 'offered' AND offer_expires_at <= $3 RETURNING id`, [d.user_id, d.session_id, now.toISOString()]);
        expired += closed.length;
        if (closed.length > 0) await syncWaitlistCount(d.user_id, d.session_id);
      }
    } catch (err) {
      console.error("[classes] waitlist expiry failed:", err);
    }
  }
  return { expired, offered };
}

/* ---------- attendance ---------- */

/** Mark a seat attended / no-show. A no-show can raise the type's no-show fee as a draft invoice (once). */
export async function checkInSeat(dataId: string, seatId: string, status: "attended" | "no_show" | "booked", opts: { chargeFee?: boolean } = {}): Promise<SeatRow> {
  const rows = await query<SeatRow>(
    `UPDATE class_bookings SET status = $3, checked_in_at = CASE WHEN $3 = 'attended' THEN NOW() ELSE NULL END, updated_at = NOW()
      WHERE user_id = $1 AND id = $2 AND status IN ('booked','attended','no_show') RETURNING ${SEAT_COLS}`,
    [dataId, seatId, status]
  );
  let seat = rows[0];
  if (!seat) throw new ClassError("not_found", "Seat not found", 404);
  if (status === "no_show" && opts.chargeFee !== false && seat.contact_id && !seat.fee_invoice_id) {
    const session = await getSession(dataId, seat.session_id);
    const cfg = session ? await loadTypeConfig(dataId, session.booking_type_id) : null;
    const type = session ? await getBookingType(dataId, session.booking_type_id) : null;
    if (session && cfg?.noShowFeeMinor && cfg.noShowFeeMinor > 0) {
      const inv = await createInvoice(dataId, {
        contact_id: seat.contact_id,
        currency: type?.currency ?? undefined, // none: the workspace currency (createInvoice)
        items: [{ description: `No-show fee: ${type?.name ?? "Class"} on ${new Date(session.starts_at).toISOString().slice(0, 10)}`, qty: 1, unit_minor: cfg.noShowFeeMinor, tax_rate_bp: 0 }],
        notes: "No-show fee",
      });
      // Only one invoice per seat, even when two people mark it at once.
      const linked = await query<SeatRow>(`UPDATE class_bookings SET fee_invoice_id = $3 WHERE user_id = $1 AND id = $2 AND fee_invoice_id IS NULL RETURNING ${SEAT_COLS}`, [dataId, seatId, inv.id]);
      if (linked[0]) seat = linked[0];
    }
  }
  if (status !== "booked") await emitEvent(dataId, { type: status === "attended" ? "class.attended" : "class.no_show", entity: "class_booking", entityId: seat.id, data: { sessionId: seat.session_id, name: seat.name, contactId: seat.contact_id, feeInvoiceId: seat.fee_invoice_id } });
  return seat;
}

export async function completeSession(dataId: string, sessionId: string): Promise<SessionRow | null> {
  await query(`UPDATE class_sessions SET status = 'completed', updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'scheduled'`, [dataId, sessionId]);
  return getSession(dataId, sessionId);
}

/* ---------- reminders ---------- */

export const CLASS_REMINDER_WINDOW_HOURS = 24;

/** Cron hook: email attendees of sessions starting within the next 24h. Each session is claimed once. */
export async function remindUpcomingClasses(now = new Date(), limit = 100): Promise<{ sessions: number; reminders: number }> {
  const due = await query<SessionRow>(
    `SELECT ${SESSION_COLS} FROM class_sessions WHERE status = 'scheduled' AND reminder_sent_at IS NULL AND starts_at > $1 AND starts_at <= $2 ORDER BY starts_at ASC LIMIT $3`,
    [now.toISOString(), new Date(now.getTime() + CLASS_REMINDER_WINDOW_HOURS * 3_600_000).toISOString(), Math.min(Math.max(limit, 1), 500)]
  );
  let sessions = 0;
  let reminders = 0;
  for (const s of due) {
    const claimed = await query<{ id: string }>(`UPDATE class_sessions SET reminder_sent_at = NOW() WHERE id = $1 AND user_id = $2 AND reminder_sent_at IS NULL RETURNING id`, [s.id, s.user_id]);
    if (!claimed[0]) continue;
    sessions += 1;
    const type = await getBookingType(s.user_id, s.booking_type_id);
    const timezone = type ? await calendarTimezone(s.user_id, type) : "UTC";
    const seats = await query<SeatRow>(`SELECT ${SEAT_COLS} FROM class_bookings WHERE user_id = $1 AND session_id = $2 AND status = 'booked' AND email IS NOT NULL LIMIT 1000`, [s.user_id, s.id]);
    const { paymentsForSession } = await import("./class-payments");
    const unpaid = await paymentsForSession(s.user_id, s.id);
    for (const seat of seats) {
      // A place that is not paid for yet is not reminded: it may still be given back.
      if (!seat.email || unpaid.get(seat.id)?.status === "awaiting") continue;
      const i18n = await getRecipientI18n(s.user_id, { contactId: seat.contact_id, email: seat.email });
      const vars = { name: seat.name, when: fmtWhen(s.starts_at, timezone, i18n) };
      const subject = renderEmail("classReminder", i18n.locale, { ...vars, class: type?.name ?? emailText("email.class.name", i18n.locale) }).subject;
      const body = renderEmail("classReminder", i18n.locale, { ...vars, class: type?.name ?? emailText("email.class.yours", i18n.locale) }).body;
      await enqueueNotification(s.user_id, { channel: "email", recipient: seat.email, subject, body, data: { sessionId: s.id, classBookingId: seat.id, kind: "class.reminder", locale: i18n.locale } }).catch(() => undefined);
      reminders += 1;
    }
  }
  return { sessions, reminders };
}
