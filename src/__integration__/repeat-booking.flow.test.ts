/**
 * Repeating an appointment from the booking itself: the visit joins its series, taken dates are skipped and reported,
 * and "this and later" leaves earlier visits alone. The customer gets one email each time, not one per visit.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const at = (days: number, hour: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(hour, 0, 0, 0);
  return d;
};
interface Made { series_id: string; bookings: Array<{ id: string; starts_at: string }>; skipped: unknown[] }

describeDb("repeating an appointment", () => {
  let org: TestOrg;
  let typeId = "";
  let series: typeof import("@/app/api/scheduling/series/route");
  let one: typeof import("@/app/api/scheduling/series/[id]/route");

  const book = async (start: Date, email: string) => {
    const { createBooking } = await import("@/lib/calendar/booking");
    return (await createBooking(org.dataId, { bookingTypeId: typeId, name: "Ana", email, startsAt: start, source: "manual", ignoreRules: true })).booking.id;
  };
  const repeat = (id: string, start: Date, email: string, count: number) =>
    api<Made & { detail?: string }>(series.POST, "/api/scheduling/series", {
      json: { from_booking_id: id, booking_type_id: typeId, name: "Ana", email, freq: "weekly", start_date: start.toISOString().slice(0, 10), start_minute: start.getUTCHours() * 60, count },
    });
  const mails = async (email: string) => Number((await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM notification_outbox WHERE user_id = $1 AND channel = 'email' AND recipient = $2`, [org.dataId, email]))!.n);
  const status = async (id: string) => (await sqlOne<{ status: string }>(`SELECT status FROM bookings WHERE id = $1`, [id]))!.status;

  beforeAll(async () => {
    org = await createTestOrg("repeat");
    setScope(org);
    series = await import("@/app/api/scheduling/series/route");
    one = await import("@/app/api/scheduling/series/[id]/route");
    const cal = await import("@/app/api/calendar/route");
    await api(cal.PATCH, "/api/calendar", { method: "PATCH", json: { timezone: "UTC", rules: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_minute: 8 * 60, end_minute: 18 * 60 })) }, expect: 200 });
    const bt = await import("@/app/api/calendar/booking-types/route");
    typeId = (await api<{ type: { id: string } }>(bt.POST, "/api/calendar/booking-types", { json: { name: "Visit", slug: "visit", duration_minutes: 60, min_notice_minutes: 0, max_days_ahead: 90 }, expect: 201 })).body.type.id;
  });
  afterAll(async () => {
    setScope(null);
    if (org) await cleanupDataIds([org.dataId]);
  });

  it("joins the visit to its series, reports taken dates, and cancels only later visits", async () => {
    const email = `${randomUUID()}@example.com`;
    const start = at(3, 10);
    const first = await book(start, email);
    await book(at(3 + 14, 10), `${randomUUID()}@example.com`); // takes the second further date
    const before = await mails(email);
    const made = await repeat(first, start, email, 3);
    expect(made.status).toBe(201);
    expect(made.body.bookings.filter((b) => b.id !== first)).toHaveLength(2);
    expect(made.body.skipped).toHaveLength(1);
    expect((await sqlOne<{ series_id: string }>(`SELECT series_id FROM bookings WHERE id = $1`, [first]))!.series_id).toBe(made.body.series_id);
    expect(await mails(email)).toBe(before + 1);

    expect((await repeat(first, start, email, 3)).status).toBe(409);

    const later = (await sql<{ id: string }>(`SELECT id FROM bookings WHERE user_id = $1 AND series_id = $2 AND id <> $3 ORDER BY starts_at`, [org.dataId, made.body.series_id, first])).map((r) => r.id);
    await api(one.POST, `/api/scheduling/series/${made.body.series_id}`, { json: { action: "cancel", from_booking_id: later[0] }, params: { id: made.body.series_id }, expect: 200 });
    expect([await status(first), ...(await Promise.all(later.map(status)))]).toEqual(["confirmed", "cancelled", "cancelled"]);
    expect(await mails(email)).toBe(before + 2);
  });
});
