import { randomUUID } from "crypto";
import { zonedParts, zonedToUtc } from "@/lib/calendar/slots";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { BookingConflictError, BookingValidationError, cancelBooking, createBooking, getBookingType, rescheduleBooking, type BookingRow } from "@/lib/calendar/booking";
import { RECURRENCE_FREQS, generateOccurrences, validateRule, type RecurrenceRule } from "./recurrence";

/**
 * Recurring appointments for one customer: a weekly / fortnightly / monthly series of ordinary
 * bookings sharing `bookings.series_id`. Occurrences that clash are skipped and reported, never forced.
 * Change one occurrence with the normal booking routes; change "this and following" here.
 */

export const SeriesInputSchema = z
  .object({
    booking_type_id: z.string().min(1).max(100),
    contact_id: z.string().max(100).nullable().optional(),
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().email().max(320).nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    freq: z.enum(RECURRENCE_FREQS),
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    start_minute: z.number().int().min(0).max(1439),
    until_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    count: z.number().int().min(1).max(104).nullable().optional(),
    staff_id: z.string().max(100).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();
export type SeriesInput = z.infer<typeof SeriesInputSchema>;

export interface SeriesResult {
  seriesId: string;
  created: BookingRow[];
  skipped: Array<{ starts_at: string; reason: string }>;
}

export class SeriesError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
    this.name = "SeriesError";
  }
}

export async function createAppointmentSeries(dataId: string, input: SeriesInput): Promise<SeriesResult> {
  const type = await getBookingType(dataId, input.booking_type_id);
  if (!type) throw new SeriesError("Booking type not found", 404);
  const cal = await queryOne<{ timezone: string }>(`SELECT timezone FROM calendars WHERE id = $1 AND user_id = $2`, [type.calendar_id, dataId]);
  const rule: RecurrenceRule = {
    freq: input.freq,
    weekdays: input.weekdays ?? [],
    startDate: input.start_date,
    startMinute: input.start_minute,
    durationMinutes: type.duration_minutes,
    untilDate: input.until_date ?? null,
    count: input.count ?? null,
    timezone: cal?.timezone ?? "UTC",
  };
  const invalid = validateRule(rule);
  if (invalid) throw new SeriesError(invalid);
  const occurrences = generateOccurrences(rule, 104);
  const seriesId = randomUUID();
  await query(
    `INSERT INTO recurrences (id, user_id, kind, booking_type_id, contact_id, freq, weekdays, start_date, start_minute, duration_minutes, until_date, occurrence_count, timezone, staff_id, resource_id, capacity, status, created_at)
     VALUES ($1, $2, 'appointment', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NULL, NULL, 'active', NOW())`,
    [seriesId, dataId, type.id, input.contact_id ?? null, rule.freq, JSON.stringify(rule.weekdays), rule.startDate, rule.startMinute, rule.durationMinutes, rule.untilDate, rule.count, rule.timezone, input.staff_id ?? null]
  );
  const created: BookingRow[] = [];
  const skipped: Array<{ starts_at: string; reason: string }> = [];
  let contactId = input.contact_id ?? null;
  for (const occ of occurrences) {
    try {
      const b = await createBooking(dataId, {
        bookingTypeId: type.id,
        contactId,
        name: input.name,
        email: input.email ?? null,
        phone: input.phone ?? null,
        startsAt: occ.start,
        notes: input.notes ?? null,
        source: "manual",
        ignoreRules: true,
        staffId: input.staff_id ?? null,
        seriesId,
        quiet: true,
      });
      contactId = contactId ?? b.booking.contact_id;
      created.push(b.booking);
    } catch (err) {
      if (err instanceof BookingConflictError || err instanceof BookingValidationError) skipped.push({ starts_at: occ.start.toISOString(), reason: err instanceof BookingConflictError ? "conflict" : err.message });
      else throw err;
    }
  }
  if (input.email && created.length > 0) {
    await enqueueNotification(dataId, {
      channel: "email",
      recipient: input.email,
      subject: `Confirmed: ${created.length} ${type.name} appointments`,
      body: `Hi ${input.name},\n\nYour recurring ${type.name} is booked for ${created.length} dates, starting ${created[0].starts_at.slice(0, 10)}.${skipped.length ? `\n\n${skipped.length} date(s) could not be booked because the time was taken.` : ""}\n`,
      data: { seriesId, kind: "booking.series" },
    }).catch(() => undefined);
  }
  return { seriesId, created, skipped };
}

export async function listSeriesBookings(dataId: string, seriesId: string): Promise<BookingRow[]> {
  return query<BookingRow>(
    `SELECT id, user_id, calendar_id, booking_type_id, contact_id, name, email, phone, starts_at, ends_at, status, notes, source, created_at, updated_at
       FROM bookings WHERE user_id = $1 AND series_id = $2 ORDER BY starts_at ASC LIMIT 200`,
    [dataId, seriesId]
  );
}

/** Cancel this and all following confirmed occurrences (or the whole series when `fromBookingId` is omitted). */
export async function cancelSeries(dataId: string, seriesId: string, opts: { fromBookingId?: string | null; reason?: string | null } = {}): Promise<{ cancelled: string[] }> {
  const all = await listSeriesBookings(dataId, seriesId);
  if (all.length === 0) throw new SeriesError("Series not found", 404);
  const pivot = opts.fromBookingId ? all.find((b) => b.id === opts.fromBookingId) : null;
  if (opts.fromBookingId && !pivot) throw new SeriesError("Booking is not part of this series", 404);
  const fromMs = pivot ? new Date(pivot.starts_at).getTime() : -Infinity;
  const cancelled: string[] = [];
  for (const b of all) {
    if (b.status !== "confirmed" || new Date(b.starts_at).getTime() < fromMs) continue;
    await cancelBooking(dataId, b.id, opts.reason ?? undefined);
    cancelled.push(b.id);
  }
  if (!pivot) await query(`UPDATE recurrences SET status = 'cancelled' WHERE user_id = $1 AND id = $2`, [dataId, seriesId]);
  return { cancelled };
}

/**
 * Shift this and following occurrences by the same offset as `fromBookingId` → `newStart`. Clashing ones are reported,
 * not moved; so are ones landing on blocked time, leave or off hours unless `force`.
 */
export async function rescheduleSeries(dataId: string, seriesId: string, fromBookingId: string, newStart: string, opts: { force?: boolean } = {}): Promise<{ moved: string[]; skipped: Array<{ id: string; reason: string }> }> {
  const all = await listSeriesBookings(dataId, seriesId);
  const pivot = all.find((b) => b.id === fromBookingId);
  if (!pivot) throw new SeriesError("Booking is not part of this series", 404);
  const delta = new Date(newStart).getTime() - new Date(pivot.starts_at).getTime();
  if (!Number.isFinite(delta)) throw new SeriesError("Invalid start");
  // Shift by wall-clock time: a move across a daylight-saving change must keep 09:00 at 09:00 for every occurrence.
  const cal = await queryOne<{ timezone: string }>(`SELECT timezone FROM calendars WHERE id = $1 AND user_id = $2`, [pivot.calendar_id, dataId]);
  const tz = cal?.timezone ?? "UTC";
  const wall = (d: Date): number => {
    const p = zonedParts(d, tz);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  };
  const wallDelta = wall(new Date(newStart)) - wall(new Date(pivot.starts_at));
  const shifted = (startsAt: string): Date => {
    const t = new Date(wall(new Date(startsAt)) + wallDelta);
    return zonedToUtc(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), t.getUTCHours() * 60 + t.getUTCMinutes(), tz);
  };
  const moved: string[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];
  const following = all.filter((b) => b.status === "confirmed" && new Date(b.starts_at).getTime() >= new Date(pivot.starts_at).getTime());
  // Move in the direction of travel so occurrences never collide with their own siblings.
  if (delta > 0) following.reverse();
  for (const b of following) {
    try {
      await rescheduleBooking(dataId, b.id, shifted(b.starts_at), "staff", { force: opts.force });
      moved.push(b.id);
    } catch (err) {
      skipped.push({ id: b.id, reason: err instanceof Error ? err.message : "error" });
    }
  }
  return { moved, skipped };
}
