import { randomUUID } from "crypto";
import { zonedParts, zonedToUtc } from "@/lib/calendar/slots";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { BookingConflictError, BookingValidationError, cancelBooking, createBooking, getBooking, getBookingExtras, getBookingType, rescheduleBooking, whenFor, type BookingRow } from "@/lib/calendar/booking";
import { emailText, renderEmail } from "@/lib/i18n/email";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import { RECURRENCE_FREQS, generateOccurrences, validateRule, type RecurrenceRule } from "./recurrence";
import { CalendarDate } from "@/lib/validation/calendar-date";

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
    start_date: CalendarDate,
    start_minute: z.number().int().min(0).max(1439),
    until_date: CalendarDate.nullable().optional(),
    count: z.number().int().min(1).max(104).nullable().optional(),
    staff_id: z.string().max(100).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
    /** Repeat this visit: it joins the series, only later dates are booked and `count` counts those. */
    from_booking_id: z.string().min(1).max(100).nullable().optional(),
  })
  .strict();
export type SeriesInput = z.infer<typeof SeriesInputSchema>;

/** Most visits one series can book. */
const MAX_VISITS = 104;
/** Open end for a series bounded by a number of visits; the generator stops after two years on its own. */
const LAST_DATE = "9999-12-31";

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

/** The dates of a series as lines of a customer email, in their language and the calendar's time zone. */
async function tellCustomer(dataId: string, template: "bookingSeries" | "bookingSeriesCancelled" | "bookingSeriesMoved", rows: readonly BookingRow[], timezone: string, seriesId: string, reason?: string | null): Promise<void> {
  const to = rows.find((r) => r.email);
  if (!to?.email) return;
  try {
    const i18n = await getRecipientI18n(dataId, { contactId: to.contact_id, email: to.email });
    const type = to.booking_type_id ? await getBookingType(dataId, to.booking_type_id) : null;
    const dates = [...rows]
      .sort((x, y) => new Date(x.starts_at).getTime() - new Date(y.starts_at).getTime())
      .map((r) => `• ${whenFor(r.starts_at, timezone, i18n)}`)
      .join("\n");
    const label = type?.name ?? emailText("email.bookingRescheduled.defaultLabel", i18n.locale);
    const msg = renderEmail(template, i18n.locale, {
      name: to.name,
      label,
      dates,
      ...(template === "bookingSeriesCancelled" ? { reasonLine: reason ? emailText("email.bookingCancelled.reasonLine", i18n.locale, { reason }) : "" } : {}),
    });
    await enqueueNotification(dataId, { channel: "email", recipient: to.email, subject: msg.subject, body: msg.body, data: { seriesId, kind: "booking.series", locale: i18n.locale } });
  } catch (err) {
    console.error("[series] customer email failed:", err);
  }
}

/** One in-app notice for the team instead of one per visit. */
async function tellTeam(dataId: string, seriesId: string, subject: string, body: string): Promise<void> {
  await enqueueNotification(dataId, { channel: "in_app", recipient: dataId, subject, body, data: { seriesId, kind: "booking.series", category: "bookings", href: "/calendar" } }).catch((err: unknown) => console.error("[series] notice failed:", err));
}

const visits = (n: number) => `${n} ${n === 1 ? "visit" : "visits"}`;

async function calendarTimezone(dataId: string, calendarId: string): Promise<string> {
  const cal = await queryOne<{ timezone: string }>(`SELECT timezone FROM calendars WHERE id = $1 AND user_id = $2`, [calendarId, dataId]);
  return cal?.timezone ?? "UTC";
}

export interface BookingSeriesInfo {
  /** The series the visit belongs to, or null when it stands alone. */
  id: string | null;
  freq: string | null;
  /** Confirmed visits of the series after this one. */
  later: number;
  staff_id: string | null;
  staff_name: string | null;
  /** The zone the calendar's times are kept in. A repeat keeps its clock time there. */
  timezone: string;
}

/** What the booking screen needs to offer "Repeat" or "this and later visits". Null when the visit is not in this workspace. */
export async function getBookingSeries(dataId: string, bookingId: string): Promise<BookingSeriesInfo | null> {
  const row = await queryOne<{ series_id: string | null; staff_id: string | null; freq: string | null; staff_name: string | null; timezone: string | null; later: string | number }>(
    `SELECT b.series_id, b.staff_id, r.freq, s.display_name AS staff_name, c.timezone,
            (SELECT COUNT(*) FROM bookings l WHERE l.user_id = b.user_id AND l.series_id = b.series_id AND l.status = 'confirmed' AND l.starts_at > b.starts_at) AS later
       FROM bookings b
       LEFT JOIN calendars c ON c.id = b.calendar_id AND c.user_id = b.user_id
       LEFT JOIN recurrences r ON r.id = b.series_id AND r.user_id = b.user_id
       LEFT JOIN staff_profiles s ON s.id = b.staff_id AND s.user_id = b.user_id
      WHERE b.user_id = $1 AND b.id = $2`,
    [dataId, bookingId]
  );
  if (!row) return null;
  return { id: row.series_id, freq: row.freq, later: Number(row.later ?? 0), staff_id: row.staff_id, staff_name: row.staff_name, timezone: row.timezone ?? "UTC" };
}

/** The visit a repeat starts from, checked against what the screen showed. */
async function loadRepeatSource(dataId: string, input: SeriesInput): Promise<{ booking: BookingRow; info: BookingSeriesInfo } | null> {
  if (!input.from_booking_id) return null;
  const [booking, info] = await Promise.all([getBooking(dataId, input.from_booking_id), getBookingSeries(dataId, input.from_booking_id)]);
  if (!booking || !info) throw new SeriesError("Booking not found", 404);
  if (booking.status !== "confirmed" && booking.status !== "completed") throw new SeriesError("Only a booking that is on or done can be repeated.");
  if (info.later > 0) throw new SeriesError("This booking already repeats. Change or cancel its later visits instead.", 409);
  const p = zonedParts(new Date(booking.starts_at), info.timezone);
  const date = `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
  if (booking.booking_type_id !== input.booking_type_id || date !== input.start_date || p.hour * 60 + p.minute !== input.start_minute) {
    throw new SeriesError("This booking has changed since you opened it. Open it again and repeat it from there.", 409);
  }
  return { booking, info };
}

export async function createAppointmentSeries(dataId: string, input: SeriesInput, now: Date = new Date()): Promise<SeriesResult> {
  const type = await getBookingType(dataId, input.booking_type_id);
  if (!type) throw new SeriesError("Booking type not found", 404);
  const source = await loadRepeatSource(dataId, input);
  if (!source && input.contact_id) {
    const owned = await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL`, [dataId, input.contact_id]);
    if (!owned) throw new SeriesError("Customer not found", 404);
  }
  const timezone = await calendarTimezone(dataId, type.calendar_id);
  const rule: RecurrenceRule = {
    freq: input.freq,
    weekdays: input.weekdays ?? [],
    startDate: input.start_date,
    startMinute: input.start_minute,
    durationMinutes: type.duration_minutes,
    untilDate: input.until_date ?? null,
    count: input.count ?? null,
    timezone,
  };
  const invalid = validateRule(rule);
  if (invalid) throw new SeriesError(invalid);
  // Repeating an existing visit keeps its day (so the 31st stays the 31st) but books only what comes after it, and never
  // in the past. The number asked for counts those further visits.
  const after = source ? Math.max(new Date(source.booking.starts_at).getTime(), now.getTime()) : -Infinity;
  const occurrences = source
    ? generateOccurrences({ ...rule, count: null, untilDate: rule.untilDate ?? LAST_DATE }).filter((o) => o.start.getTime() > after).slice(0, Math.min(rule.count ?? MAX_VISITS, MAX_VISITS))
    : generateOccurrences(rule, MAX_VISITS);
  if (source && occurrences.length === 0) throw new SeriesError("There is no later date to book. Pick a later end date.");
  // Dates stop after two years: say so instead of booking fewer visits than asked for.
  if (source && rule.count && !rule.untilDate && occurrences.length < rule.count) throw new SeriesError(`Visits can be booked up to two years ahead, which is ${occurrences.length} at most here. Enter a smaller number.`);

  const seriesId = randomUUID();
  const staffId = input.staff_id ?? source?.info.staff_id ?? null;
  if (source) {
    // The visit joins the series first. Two people repeating it at once: only one gets past here.
    const claimed = await query<{ id: string }>(
      `UPDATE bookings SET series_id = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND COALESCE(series_id, '') = $4 RETURNING id`,
      [dataId, source.booking.id, seriesId, source.info.id ?? ""]
    );
    if (claimed.length === 0) throw new SeriesError("Someone else has just repeated this booking. Open it again to see the visits.", 409);
  }
  const giveBack = async () => {
    if (source) await query(`UPDATE bookings SET series_id = $4 WHERE user_id = $1 AND id = $2 AND series_id = $3`, [dataId, source.booking.id, seriesId, source.info.id]);
  };
  const created: BookingRow[] = [];
  const skipped: Array<{ starts_at: string; reason: string }> = [];
  let contactId = source ? source.booking.contact_id : (input.contact_id ?? null);
  try {
    const siteAddress = source ? ((await getBookingExtras(dataId, [source.booking.id])).get(source.booking.id)?.site_address ?? null) : null;
    await query(
      `INSERT INTO recurrences (id, user_id, kind, booking_type_id, contact_id, freq, weekdays, start_date, start_minute, duration_minutes, until_date, occurrence_count, timezone, staff_id, resource_id, capacity, status, created_at)
       VALUES ($1, $2, 'appointment', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NULL, NULL, 'active', NOW())`,
      [seriesId, dataId, type.id, contactId, rule.freq, JSON.stringify(rule.weekdays), rule.startDate, rule.startMinute, rule.durationMinutes, rule.untilDate, rule.count, rule.timezone, staffId]
    );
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
          staffId,
          seriesId,
          siteAddress,
          quiet: true,
        });
        contactId = contactId ?? b.booking.contact_id;
        created.push(b.booking);
      } catch (err) {
        if (err instanceof BookingConflictError || err instanceof BookingValidationError) skipped.push({ starts_at: occ.start.toISOString(), reason: err instanceof BookingConflictError ? "conflict" : err.message });
        else throw err;
      }
    }
  } catch (err) {
    // Stopped part way: the visits already booked stand, so the customer still hears about them.
    if (created.length === 0) await giveBack().catch(() => undefined);
    else await tellCustomer(dataId, "bookingSeries", created, timezone, seriesId);
    throw err;
  }
  if (created.length === 0) {
    // Nothing was booked, so nothing repeats.
    await giveBack();
    await query(`UPDATE recurrences SET status = 'cancelled' WHERE user_id = $1 AND id = $2`, [dataId, seriesId]);
    return { seriesId, created, skipped };
  }
  await tellCustomer(dataId, "bookingSeries", created, timezone, seriesId);
  await tellTeam(dataId, seriesId, `Repeating booking: ${input.name}`, `${visits(created.length)} of ${type.name} booked for ${input.name}.${skipped.length ? ` ${visits(skipped.length)} could not be booked.` : ""}`);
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
  let stopped: unknown = null;
  for (const b of all) {
    if (b.status !== "confirmed" || new Date(b.starts_at).getTime() < fromMs) continue;
    try {
      await cancelBooking(dataId, b.id, opts.reason ?? undefined, { quiet: true });
    } catch (err) {
      // Stopped part way: tell the customer about the visits that are off before passing the error on.
      stopped = err;
      break;
    }
    cancelled.push(b.id);
  }
  if (!pivot && !stopped) await query(`UPDATE recurrences SET status = 'cancelled' WHERE user_id = $1 AND id = $2`, [dataId, seriesId]);
  if (cancelled.length > 0) {
    // One message with every date, not one per visit.
    const rows = all.filter((b) => cancelled.includes(b.id));
    await tellCustomer(dataId, "bookingSeriesCancelled", rows, await calendarTimezone(dataId, rows[0].calendar_id), seriesId, opts.reason);
    await tellTeam(dataId, seriesId, `Visits cancelled: ${rows[0].name}`, `${visits(cancelled.length)} with ${rows[0].name} cancelled.`);
  }
  if (stopped) throw stopped;
  return { cancelled };
}

/**
 * Shift this and following occurrences by the same offset as `fromBookingId` → `newStart`. Clashing ones are reported,
 * not moved; so are ones landing on blocked time, leave or off hours unless `force`.
 */
export async function rescheduleSeries(dataId: string, seriesId: string, fromBookingId: string, newStart: string, opts: { force?: boolean } = {}): Promise<{ moved: string[]; skipped: Array<{ id: string; reason: string; starts_at: string }> }> {
  const all = await listSeriesBookings(dataId, seriesId);
  const pivot = all.find((b) => b.id === fromBookingId);
  if (!pivot) throw new SeriesError("Booking is not part of this series", 404);
  const delta = new Date(newStart).getTime() - new Date(pivot.starts_at).getTime();
  if (!Number.isFinite(delta)) throw new SeriesError("Invalid start");
  // Shift by wall-clock time: a move across a daylight-saving change must keep 09:00 at 09:00 for every occurrence.
  const tz = await calendarTimezone(dataId, pivot.calendar_id);
  const wall = (d: Date): number => {
    const p = zonedParts(d, tz);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  };
  const wallDelta = wall(new Date(newStart)) - wall(new Date(pivot.starts_at));
  const shifted = (startsAt: string): Date => {
    const t = new Date(wall(new Date(startsAt)) + wallDelta);
    return zonedToUtc(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), t.getUTCHours() * 60 + t.getUTCMinutes(), tz);
  };
  if (delta === 0) throw new SeriesError("Pick a different date or time.");
  const moved: BookingRow[] = [];
  const skipped: Array<{ id: string; reason: string; starts_at: string }> = [];
  const following = all.filter((b) => b.status === "confirmed" && new Date(b.starts_at).getTime() >= new Date(pivot.starts_at).getTime());
  // Move in the direction of travel so occurrences never collide with their own siblings.
  if (delta > 0) following.reverse();
  for (const b of following) {
    try {
      moved.push(await rescheduleBooking(dataId, b.id, shifted(b.starts_at), "staff", { force: opts.force, quiet: true }));
    } catch (err) {
      skipped.push({ id: b.id, starts_at: new Date(b.starts_at).toISOString(), reason: err instanceof Error ? err.message : "error" });
    }
  }
  if (moved.length > 0) {
    await tellCustomer(dataId, "bookingSeriesMoved", moved, tz, seriesId);
    await tellTeam(dataId, seriesId, `Visits moved: ${pivot.name}`, `${visits(moved.length)} with ${pivot.name} moved.${skipped.length ? ` ${visits(skipped.length)} kept their old time.` : ""}`);
  }
  return { moved: moved.map((b) => b.id), skipped };
}
