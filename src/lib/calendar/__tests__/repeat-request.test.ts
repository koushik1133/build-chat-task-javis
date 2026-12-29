import { describe, expect, it } from "vitest";
import { SeriesInputSchema } from "@/lib/scheduling/series";
import { buildRepeatRequest, canChangeLater, canRepeat, cancelLaterBody, moveLaterBody, skipReason, type BookingSeriesDetail, type RepeatForm } from "../repeat-request";

const source = { id: "b1", booking_type_id: "t1", name: "Ana", email: "ana@example.com", phone: null, notes: "Quiet room", starts_at: "2026-07-01T23:30:00.000Z" };
const form: RepeatForm = { freq: "weekly", ends: "count", count: "6", until: "" };
const series = (over: Partial<BookingSeriesDetail> = {}): BookingSeriesDetail => ({ id: null, freq: null, later: 0, staff_id: null, staff_name: null, timezone: "Europe/London", ...over });

describe("repeat request", () => {
  it("sends the visit's own date and time in the calendar's time zone, and the server accepts the shape", () => {
    const r = buildRepeatRequest(source, form, "Europe/London");
    expect(r).toEqual({ ok: true, body: { from_booking_id: "b1", booking_type_id: "t1", name: "Ana", email: "ana@example.com", phone: null, notes: "Quiet room", freq: "weekly", start_date: "2026-07-02", start_minute: 30, count: 6 } });
    if (r.ok) expect(SeriesInputSchema.safeParse(r.body).success).toBe(true);
  });
  it("sends an end date instead of a number when asked", () => {
    const r = buildRepeatRequest(source, { ...form, freq: "monthly", ends: "date", until: "2026-12-31" }, "Europe/London");
    expect(r.ok && r.body).toMatchObject({ freq: "monthly", until_date: "2026-12-31" });
    if (r.ok) {
      expect(r.body).not.toHaveProperty("count");
      expect(SeriesInputSchema.safeParse(r.body).success).toBe(true);
    }
  });
  it("explains what is wrong in plain words", () => {
    for (const count of ["", "0", "105", "2.5"]) expect(buildRepeatRequest(source, { ...form, count }, "UTC").ok, count).toBe(false);
    expect(buildRepeatRequest(source, { ...form, ends: "date", until: "2026-07-01" }, "UTC")).toEqual({ ok: false, error: "The last date must be after this booking." });
    expect(buildRepeatRequest({ ...source, booking_type_id: null }, form, "UTC").ok).toBe(false);
  });
  it("changes only this visit and later ones", () => {
    expect(cancelLaterBody("b3")).toEqual({ action: "cancel", from_booking_id: "b3" });
    expect(moveLaterBody("b3", "2026-07-02T10:00:00.000Z", false)).toEqual({ action: "reschedule", from_booking_id: "b3", starts_at: "2026-07-02T10:00:00.000Z" });
    expect(moveLaterBody("b3", "x", true)).toMatchObject({ force: true });
  });
  it("offers actions only when they can work and only to people who can edit", () => {
    const b = { status: "confirmed", booking_type_id: "t1" };
    expect(canRepeat(b, series(), true)).toBe(true);
    expect(canRepeat(b, series(), false)).toBe(false);
    expect(canRepeat({ ...b, booking_type_id: null }, series(), true)).toBe(false);
    expect(canRepeat({ ...b, status: "cancelled" }, series(), true)).toBe(false);
    expect(canRepeat(b, null, true)).toBe(false);
    expect(canRepeat(b, series({ id: "s", later: 2 }), true)).toBe(false);
    expect(canChangeLater(b, series({ id: "s", later: 2 }), true)).toBe(true);
    expect(canChangeLater(b, series({ id: "s", later: 2 }), false)).toBe(false);
    expect(canChangeLater(b, series({ id: "s", later: 0 }), true)).toBe(false);
  });
  it("words a clash", () => {
    expect(skipReason("conflict")).toBe("That time is already taken or blocked.");
    expect(skipReason("That time is blocked on the calendar.")).toBe("That time is blocked on the calendar.");
  });
});
