/**
 * Repeating a customer's appointment: what the booking screen sends and how it words the answer. No server imports, so
 * the screen and the tests share it.
 */
import { instantToZonedWall } from "./zoned";

export const REPEAT_FREQS = [
  { value: "weekly", label: "Every week" },
  { value: "fortnightly", label: "Every two weeks" },
  { value: "monthly", label: "Every month" },
] as const;
export type RepeatFreq = (typeof REPEAT_FREQS)[number]["value"];

/** The series a booking belongs to, as GET /api/bookings/[id] returns it. */
export interface BookingSeriesDetail {
  id: string | null;
  freq: string | null;
  later: number;
  staff_id: string | null;
  staff_name: string | null;
  /** The zone the calendar keeps its times in. */
  timezone: string;
}

export interface RepeatForm {
  freq: RepeatFreq;
  /** End after a number of further visits, or on a date. */
  ends: "count" | "date";
  count: string;
  until: string;
}

export interface RepeatSource {
  id: string;
  booking_type_id: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  notes: string | null;
  starts_at: string;
}

export const MAX_REPEAT_VISITS = 104;

/** The request for POST /api/scheduling/series, or what is wrong with the form in plain words. */
export function buildRepeatRequest(source: RepeatSource, form: RepeatForm, timezone: string): { ok: true; body: Record<string, unknown> } | { ok: false; error: string } {
  if (!source.booking_type_id) return { ok: false, error: "Only a booking made from a booking type can repeat." };
  const wall = instantToZonedWall(source.starts_at, timezone);
  if (!wall.date) return { ok: false, error: "This booking has no valid time." };
  const [h, m] = wall.time.split(":").map(Number);
  const base = {
    from_booking_id: source.id,
    booking_type_id: source.booking_type_id,
    name: source.name,
    email: source.email,
    phone: source.phone,
    notes: source.notes,
    freq: form.freq,
    start_date: wall.date,
    start_minute: h * 60 + m,
  };
  if (form.ends === "count") {
    const count = Number(form.count);
    if (!Number.isInteger(count) || count < 1 || count > MAX_REPEAT_VISITS) return { ok: false, error: `Enter how many more visits to book, from 1 to ${MAX_REPEAT_VISITS}.` };
    return { ok: true, body: { ...base, count } };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.until)) return { ok: false, error: "Pick the last date." };
  if (form.until <= wall.date) return { ok: false, error: "The last date must be after this booking." };
  return { ok: true, body: { ...base, until_date: form.until } };
}

/** Why a date was left out, in words. */
export function skipReason(reason: string): string {
  if (reason === "conflict" || /no longer available/i.test(reason)) return "That time is already taken or blocked.";
  return reason;
}

export const cancelLaterBody = (bookingId: string) => ({ action: "cancel", from_booking_id: bookingId });
export const moveLaterBody = (bookingId: string, startsAt: string, force: boolean) => ({ action: "reschedule", from_booking_id: bookingId, starts_at: startsAt, ...(force ? { force: true } : {}) });

/** Whether the screen offers "Repeat": an appointment of a booking type that is on or done and has nothing repeating after it. */
export function canRepeat(b: { status: string; booking_type_id: string | null }, series: BookingSeriesDetail | null | undefined, canEdit: boolean): boolean {
  return Boolean(canEdit && series && b.booking_type_id && (b.status === "confirmed" || b.status === "completed") && series.later === 0);
}

/** Whether "this and later visits" can be changed from here. */
export function canChangeLater(b: { status: string }, series: BookingSeriesDetail | null | undefined, canEdit: boolean): boolean {
  return Boolean(canEdit && series?.id && b.status === "confirmed" && series.later > 0);
}
