import { createHash, randomUUID } from "crypto";
import { z } from "zod";
import { isUndefinedColumn, query, queryOne, withRetry } from "@/lib/dsql";
import { WorkLockedError, withWorkLock } from "@/lib/system/work-lock";
import { emitEvent } from "@/lib/events/bus";
import { staffContact } from "./staff-contact";
import { zonedToUtc } from "@/lib/calendar/slots";
import { ClassError, bookSeat, cancelSeat, getSession, type SessionRow } from "./classes";
import { parseYmd } from "./recurrence";
import { CalendarDate } from "@/lib/validation/calendar-date";

/**
 * Term or course enrolment on a repeating class (a timetable made with "repeat").
 *
 * Enrolling a customer once seats them in every session of the series that is still to come, inside the dates
 * given. A session added to the series later seats them too (`seatEnrolmentsInSession`, and the sweep
 * `seatAllEnrolments`). Ending an enrolment removes only the seats of sessions that have not started.
 *
 * One row of `class_enrolment_seats` per (enrolment, session) is the claim: it is inserted with
 * ON CONFLICT DO NOTHING before the seat is booked, so two workers never seat the same person twice. A seat that
 * could not be booked (class full) releases its claim and is tried again at the next sweep.
 */

export class EnrolmentError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 400) {
    super(message);
    this.name = "EnrolmentError";
  }
}

export const EnrolInputSchema = z
  .object({
    recurrence_id: z.string().min(1).max(100),
    contact_id: z.string().min(1).max(100).optional(),
    contact: z.object({ name: z.string().trim().min(1).max(200), email: z.string().trim().toLowerCase().email().max(320), phone: z.string().trim().max(40).optional() }).strict().optional(),
    /** First day of the enrolment. Omitted: the first session still to come. */
    from_date: CalendarDate.nullable().optional(),
    /** Last day (inclusive). Omitted: to the end of the series, including sessions added later. */
    to_date: CalendarDate.nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .strict()
  .refine((v) => Boolean(v.contact_id) !== Boolean(v.contact), { message: "Choose a customer, or type a new one" });
export type EnrolInput = z.infer<typeof EnrolInputSchema>;

interface EnrolRow {
  id: string;
  user_id: string;
  recurrence_id: string;
  contact_id: string;
  name: string;
  email: string | null;
  phone: string | null;
  from_at: string | Date | null;
  to_at: string | Date | null;
  status: string;
  note: string | null;
  created_at: string | Date;
}

const COLS = "id, user_id, recurrence_id, contact_id, name, email, phone, from_at, to_at, status, note, created_at";

export interface EnrolmentDTO {
  id: string;
  recurrence_id: string;
  contact_id: string;
  name: string;
  email: string | null;
  from_at: string | null;
  to_at: string | null;
  status: "active" | "ended";
  note: string | null;
  created_at: string;
  /** Sessions still to come that this person holds a seat in. */
  upcoming_seats: number;
}

const iso = (v: string | Date | null): string | null => (v ? new Date(v).toISOString() : null);
const toDto = (r: EnrolRow, upcoming = 0): EnrolmentDTO => ({ id: r.id, recurrence_id: r.recurrence_id, contact_id: r.contact_id, name: r.name, email: r.email, from_at: iso(r.from_at), to_at: iso(r.to_at), status: r.status === "ended" ? "ended" : "active", note: r.note, created_at: new Date(r.created_at).toISOString(), upcoming_seats: upcoming });

export interface Skipped {
  session_id: string;
  starts_at: string;
  reason: string;
}

export interface SeatingResult {
  seated: number;
  skipped: Skipped[];
}

async function recurrenceFor(dataId: string, id: string): Promise<{ id: string; timezone: string; booking_type_id: string | null }> {
  const r = await queryOne<{ id: string; timezone: string; booking_type_id: string | null }>(`SELECT id, timezone, booking_type_id FROM recurrences WHERE user_id = $1 AND id = $2 AND kind = 'class' AND status = 'active'`, [dataId, id]);
  if (!r) throw new EnrolmentError("not_found", "That repeating class was not found", 404);
  return r;
}

/** Start of a local day as an instant. */
function dayStart(ymd: string, timezone: string): Date {
  const p = parseYmd(ymd);
  if (!p) throw new EnrolmentError("invalid_date", "That is not a date");
  return zonedToUtc(p.y, p.m, p.d, 0, timezone);
}

/** The instant after a local day ends (exclusive bound). */
function dayAfter(ymd: string, timezone: string): Date {
  const p = parseYmd(ymd);
  if (!p) throw new EnrolmentError("invalid_date", "That is not a date");
  const next = new Date(Date.UTC(p.y, p.m - 1, p.d + 1));
  return zonedToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, timezone);
}

/** Sessions of the series a person is entitled to: still to come, scheduled, inside the enrolment's dates. */
async function entitledSessions(dataId: string, e: Pick<EnrolRow, "recurrence_id" | "from_at" | "to_at">, now: Date, sessionId?: string): Promise<SessionRow[]> {
  const params: unknown[] = [dataId, e.recurrence_id, now.toISOString()];
  let sql = `SELECT id, user_id, booking_type_id, starts_at, ends_at, staff_id, resource_id, capacity, booked_count, waitlist_count, status, recurrence_id, created_at, updated_at FROM class_sessions WHERE user_id = $1 AND recurrence_id = $2 AND status = 'scheduled' AND starts_at > $3`;
  if (e.from_at) {
    params.push(new Date(e.from_at).toISOString());
    sql += ` AND starts_at >= $${params.length}`;
  }
  if (e.to_at) {
    params.push(new Date(e.to_at).toISOString());
    sql += ` AND starts_at < $${params.length}`;
  }
  if (sessionId) {
    params.push(sessionId);
    sql += ` AND id = $${params.length}`;
  }
  return query<SessionRow>(`${sql} ORDER BY starts_at ASC LIMIT 400`, params);
}

/** One claim per (session, customer), whichever enrolment asks. */
export const claimId = (sessionId: string, contactId: string): string => `ecs_${createHash("sha256").update(`${sessionId}\n${contactId}`).digest("hex").slice(0, 40)}`;

/** Seat one enrolled person in the sessions they are entitled to and not yet seated in. */
async function seatOne(dataId: string, e: EnrolRow, now: Date, sessionId?: string): Promise<SeatingResult> {
  const out: SeatingResult = { seated: 0, skipped: [] };
  for (const s of await entitledSessions(dataId, e, now, sessionId)) {
    // Already holding a seat (booked by hand or by an earlier pass): nothing to do.
    const held = await queryOne<{ id: string }>(`SELECT id FROM class_bookings WHERE user_id = $1 AND session_id = $2 AND contact_id = $3 AND status IN ('booked', 'attended') LIMIT 1`, [dataId, s.id, e.contact_id]);
    if (held) continue;
    // The claim's id comes from the person and the session, not from the enrolment: if two enrolments of the same
    // customer exist (two requests at once), only one of them can win the seat.
    const claim = await withRetry(() =>
      query<{ id: string }>(`INSERT INTO class_enrolment_seats (id, user_id, enrolment_id, session_id, created_at) VALUES ($1, $2, $3, $4, NOW()) ON CONFLICT DO NOTHING RETURNING id`, [claimId(s.id, e.contact_id), dataId, e.id, s.id])
    );
    if (!claim[0]) continue;
    try {
      const booked = await bookSeat(dataId, s.id, { name: e.name, email: e.email, phone: e.phone, contactId: e.contact_id, source: "enrolment", waivePayment: true, enrolmentId: e.id, quiet: true });
      await query(`UPDATE class_enrolment_seats SET seat_id = $2 WHERE id = $1`, [claim[0].id, booked.seat.id]);
      out.seated += 1;
    } catch (err) {
      await query(`DELETE FROM class_enrolment_seats WHERE id = $1`, [claim[0].id]).catch(() => undefined);
      if (err instanceof ClassError && err.code === "already_booked") continue;
      out.skipped.push({ session_id: s.id, starts_at: new Date(s.starts_at).toISOString(), reason: err instanceof ClassError ? err.code : "error" });
      if (!(err instanceof ClassError)) console.error("[enrolments] seating failed:", err);
    }
  }
  return out;
}

/**
 * Enrol a customer in a repeating class and seat them in every session still to come. Enrolling someone who is
 * already enrolled changes their dates and seats whatever is missing.
 */
export async function enrol(dataId: string, input: EnrolInput, actor: string, now: Date = new Date()): Promise<{ enrolment: EnrolmentDTO } & SeatingResult> {
  const rec = await recurrenceFor(dataId, input.recurrence_id);
  let who: { id: string; name: string; email: string | null; phone: string | null };
  if (input.contact_id) {
    const c = await queryOne<{ id: string; full_name: string | null; email: string | null; phone: string | null }>(`SELECT id, full_name, email, phone FROM crm_contacts WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL`, [dataId, input.contact_id]);
    if (!c) throw new EnrolmentError("contact_not_found", "That customer was not found", 404);
    who = { id: c.id, name: c.full_name?.trim() || c.email || "Student", email: c.email?.trim().toLowerCase() || null, phone: c.phone };
  } else {
    const c = input.contact as NonNullable<EnrolInput["contact"]>;
    who = { id: await staffContact(dataId, c), name: c.name, email: c.email, phone: c.phone ?? null };
  }
  const fromAt = input.from_date ? dayStart(input.from_date, rec.timezone) : null;
  const toAt = input.to_date ? dayAfter(input.to_date, rec.timezone) : null;
  if (fromAt && toAt && toAt.getTime() <= fromAt.getTime()) throw new EnrolmentError("invalid_dates", "The end date is before the start date", 422);

  // One at a time per customer and series, or two requests at once both find nothing and enrol (and seat) them twice.
  const { row, insertedId } = await withWorkLock(`enrol:${dataId}:${rec.id}:${who.id}`, async () => {
    const existing = await queryOne<EnrolRow>(`SELECT ${COLS} FROM class_enrolments WHERE user_id = $1 AND recurrence_id = $2 AND contact_id = $3 AND status = 'active' ORDER BY created_at ASC, id ASC LIMIT 1`, [dataId, rec.id, who.id]);
    const id = existing?.id ?? randomUUID();
    if (existing) {
      await query(`UPDATE class_enrolments SET from_at = $3, to_at = $4, note = COALESCE($5, note), updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'active'`, [dataId, id, fromAt?.toISOString() ?? null, toAt?.toISOString() ?? null, input.note ?? null]);
    } else {
      await query(
        `INSERT INTO class_enrolments (id, user_id, recurrence_id, contact_id, name, email, phone, from_at, to_at, status, note, created_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'active', $10, $11, NOW(), NOW())`,
        [id, dataId, rec.id, who.id, who.name.slice(0, 200), who.email, who.phone?.slice(0, 40) ?? null, fromAt?.toISOString() ?? null, toAt?.toISOString() ?? null, input.note ?? null, actor]
      );
      void emitEvent(dataId, { type: "class.enrolled", entity: "class_enrolment", entityId: id, data: { recurrenceId: rec.id, contactId: who.id, name: who.name } }).catch(() => undefined);
    }
    return { row: await queryOne<EnrolRow>(`SELECT ${COLS} FROM class_enrolments WHERE user_id = $1 AND id = $2 AND status = 'active'`, [dataId, id]), insertedId: existing ? null : id };
  }, 5_000).catch((err) => {
    throw err instanceof WorkLockedError ? new EnrolmentError("busy", "This customer is being enrolled right now. Please try again in a moment.", 409) : err;
  });
  if (!row) throw new EnrolmentError("not_found", "The enrolment could not be saved", 500);
  // New dates on an enrolment that already existed: give back the seats that fall outside them.
  if (!insertedId) await releaseSeats(dataId, row.id, now, (startsAt) => (fromAt !== null && startsAt < fromAt) || (toAt !== null && startsAt >= toAt), "Enrolment dates changed");
  if (!insertedId) await (await import("./tuition")).tuitionDatesChanged(dataId, row.id).catch((err) => console.error("[enrolments] tuition not updated:", err instanceof Error ? err.message : err));
  const seating = await seatOne(dataId, row, now);
  return { enrolment: toDto(row, await upcomingSeats(dataId, row.id, now)), ...seating };
}

async function upcomingSeats(dataId: string, enrolmentId: string, now: Date): Promise<number> {
  const r = await queryOne<{ n: string | number }>(
    `SELECT COUNT(*) AS n FROM class_enrolment_seats es JOIN class_bookings b ON b.id = es.seat_id AND b.user_id = es.user_id JOIN class_sessions s ON s.id = es.session_id AND s.user_id = es.user_id
      WHERE es.user_id = $1 AND es.enrolment_id = $2 AND b.status = 'booked' AND s.starts_at > $3`,
    [dataId, enrolmentId, now.toISOString()]
  );
  return Number(r?.n ?? 0);
}

/** A session was added to a series: seat everyone enrolled whose dates cover it. */
export async function seatEnrolmentsInSession(dataId: string, sessionId: string, now: Date = new Date()): Promise<SeatingResult> {
  const total: SeatingResult = { seated: 0, skipped: [] };
  const session = await getSession(dataId, sessionId);
  if (!session?.recurrence_id) return total;
  let people: EnrolRow[];
  try {
    people = await query<EnrolRow>(`SELECT ${COLS} FROM class_enrolments WHERE user_id = $1 AND recurrence_id = $2 AND status = 'active' ORDER BY created_at ASC LIMIT 500`, [dataId, session.recurrence_id]);
  } catch (err) {
    if (isUndefinedTable(err)) return total;
    throw err;
  }
  for (const e of people) {
    const r = await seatOne(dataId, e, now, sessionId);
    total.seated += r.seated;
    total.skipped.push(...r.skipped);
  }
  return total;
}

function isUndefinedTable(err: unknown): boolean {
  const e = err && typeof err === "object" ? (err as { code?: unknown; cause?: { code?: unknown } }) : null;
  return String(e?.code ?? "") === "42P01" || String(e?.cause?.code ?? "") === "42P01" || isUndefinedColumn(err);
}

/**
 * Give back the enrolment's seats in the sessions still to come that `drop` picks. The claim goes with the seat, so
 * enrolling the same customer again seats them again. A claim left with no seat (a seating that was interrupted)
 * goes too, or that session could never be filled.
 */
async function releaseSeats(dataId: string, enrolmentId: string, now: Date, drop: (startsAt: Date) => boolean, reason: string): Promise<{ removed: number; kept: number }> {
  const claims = await query<{ claim_id: string; seat_id: string | null; seat_status: string | null; starts_at: string | Date }>(
    `SELECT es.id AS claim_id, es.seat_id, b.status AS seat_status, s.starts_at FROM class_enrolment_seats es JOIN class_sessions s ON s.id = es.session_id AND s.user_id = es.user_id
       LEFT JOIN class_bookings b ON b.id = es.seat_id AND b.user_id = es.user_id WHERE es.user_id = $1 AND es.enrolment_id = $2 LIMIT 1000`,
    [dataId, enrolmentId]
  );
  let removed = 0;
  let kept = 0;
  for (const c of claims) {
    const startsAt = new Date(c.starts_at);
    if (startsAt.getTime() <= now.getTime()) {
      if (c.seat_id) kept += 1;
      continue;
    }
    if (!drop(startsAt)) continue;
    try {
      // A seat someone already cancelled by hand is not "released" a second time.
      if (c.seat_id && c.seat_status !== "cancelled") {
        const seat = await cancelSeat(dataId, c.seat_id, reason, { actor: "staff", now });
        if (seat?.status !== "cancelled") continue;
        removed += 1;
      }
      await query(`DELETE FROM class_enrolment_seats WHERE user_id = $1 AND id = $2`, [dataId, c.claim_id]).catch(() => undefined);
    } catch (err) {
      console.error("[enrolments] could not remove a seat:", err);
    }
  }
  return { removed, kept };
}

/**
 * End an enrolment. Seats in sessions that have not started are cancelled (and offered to the waitlist); seats in
 * sessions that already started or ended are left as they are, with their attendance.
 */
export async function unenrol(dataId: string, id: string, actor: string, now: Date = new Date()): Promise<{ enrolment: EnrolmentDTO; removed: number; kept: number }> {
  const ended = await query<EnrolRow>(`UPDATE class_enrolments SET status = 'ended', ended_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'active' RETURNING ${COLS}`, [dataId, id]);
  if (!ended[0]) {
    const existing = await queryOne<EnrolRow>(`SELECT ${COLS} FROM class_enrolments WHERE user_id = $1 AND id = $2`, [dataId, id]);
    if (!existing) throw new EnrolmentError("not_found", "Enrolment not found", 404);
    return { enrolment: toDto(existing), removed: 0, kept: 0 };
  }
  const { removed, kept } = await releaseSeats(dataId, id, now, () => true, "Unenrolled");
  // Billing stops with the enrolment. A failure here is picked up by the billing job, which looks for ended enrolments.
  await (await import("./tuition")).endTuition(dataId, id, now).catch((err) => console.error("[enrolments] tuition not stopped:", err instanceof Error ? err.message : err));
  void emitEvent(dataId, { type: "class.unenrolled", entity: "class_enrolment", entityId: id, data: { by: actor, removed, kept } }).catch(() => undefined);
  return { enrolment: toDto(ended[0]), removed, kept };
}

export async function listEnrolments(dataId: string, recurrenceId: string, now: Date = new Date()): Promise<EnrolmentDTO[]> {
  const rows = await query<EnrolRow>(`SELECT ${COLS} FROM class_enrolments WHERE user_id = $1 AND recurrence_id = $2 AND status = 'active' ORDER BY name ASC LIMIT 500`, [dataId, recurrenceId]);
  const out: EnrolmentDTO[] = [];
  for (const r of rows) out.push(toDto(r, await upcomingSeats(dataId, r.id, now)));
  return out;
}

export interface SeriesView {
  id: string;
  booking_type_id: string | null;
  type_name: string | null;
  freq: string;
  weekdays: number[];
  start_minute: number;
  timezone: string;
  upcoming: number;
  next_at: string | null;
  last_at: string | null;
  enrolled: number;
}

/** Repeating classes with how many sessions are left and how many people are enrolled. */
export async function listSeries(dataId: string, now: Date = new Date()): Promise<SeriesView[]> {
  try {
    const rows = await query<{ id: string; booking_type_id: string | null; type_name: string | null; freq: string; weekdays: string; start_minute: number; timezone: string; upcoming: string | number; next_at: string | Date | null; last_at: string | Date | null; enrolled: string | number }>(
      `SELECT r.id, r.booking_type_id, t.name AS type_name, r.freq, r.weekdays, r.start_minute, r.timezone,
              (SELECT COUNT(*) FROM class_sessions s WHERE s.user_id = r.user_id AND s.recurrence_id = r.id AND s.status = 'scheduled' AND s.starts_at > $2) AS upcoming,
              (SELECT MIN(s.starts_at) FROM class_sessions s WHERE s.user_id = r.user_id AND s.recurrence_id = r.id AND s.status = 'scheduled' AND s.starts_at > $2) AS next_at,
              (SELECT MAX(s.starts_at) FROM class_sessions s WHERE s.user_id = r.user_id AND s.recurrence_id = r.id AND s.status = 'scheduled') AS last_at,
              (SELECT COUNT(*) FROM class_enrolments e WHERE e.user_id = r.user_id AND e.recurrence_id = r.id AND e.status = 'active') AS enrolled
         FROM recurrences r LEFT JOIN booking_types t ON t.id = r.booking_type_id AND t.user_id = r.user_id
        WHERE r.user_id = $1 AND r.kind = 'class' AND r.status = 'active' ORDER BY r.created_at DESC LIMIT 100`,
      [dataId, now.toISOString()]
    );
    return rows.map((r) => {
      let weekdays: number[] = [];
      try {
        const v: unknown = JSON.parse(r.weekdays);
        if (Array.isArray(v)) weekdays = v.filter((x): x is number => typeof x === "number");
      } catch {
        weekdays = [];
      }
      return { id: r.id, booking_type_id: r.booking_type_id, type_name: r.type_name, freq: r.freq, weekdays, start_minute: Number(r.start_minute), timezone: r.timezone, upcoming: Number(r.upcoming), next_at: iso(r.next_at), last_at: iso(r.last_at), enrolled: Number(r.enrolled) };
    });
  } catch (err) {
    if (isUndefinedTable(err)) return [];
    throw err;
  }
}

/** Cron hook: seat every active enrolment in sessions it does not hold yet (a series extended, a full class freed). */
export async function seatAllEnrolments(now: Date = new Date(), limit = 200): Promise<{ enrolments: number; seated: number }> {
  let rows: EnrolRow[];
  try {
    rows = await query<EnrolRow>(`SELECT ${COLS} FROM class_enrolments WHERE status = 'active' ORDER BY updated_at ASC LIMIT $1`, [Math.min(Math.max(limit, 1), 1000)]);
  } catch (err) {
    if (isUndefinedTable(err)) return { enrolments: 0, seated: 0 };
    throw err;
  }
  let seated = 0;
  for (const e of rows) {
    try {
      seated += (await seatOne(e.user_id, e, now)).seated;
      // Oldest-touched first: the next sweep starts with the enrolments this one did not reach.
      await query(`UPDATE class_enrolments SET updated_at = NOW() WHERE id = $1 AND user_id = $2`, [e.id, e.user_id]);
    } catch (err) {
      console.error("[enrolments] sweep failed for one enrolment:", err instanceof Error ? err.message : err);
    }
  }
  return { enrolments: rows.length, seated };
}
