/**
 * Staff moving a booking.
 *
 * Blocked time, the assigned person's approved leave and off hours answer "confirm_move" and change nothing until sent
 * again with `force`. A double-booking stays refused. The scheduled field job made from the booking moves with it when
 * asked, so its reminder follows.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

interface MoveReply {
  error?: string;
  warnings?: Array<{ code: string; message: string }>;
  job?: { id: string; number: string; moved: boolean } | null;
}

/** `days` from today at `hour`:`minute` UTC (the workspace and calendar are on UTC). */
const at = (days: number, hour: number, minute = 0) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(hour, minute, 0, 0);
  return d;
};
const day = (days: number) => at(days, 0).toISOString().slice(0, 10);

describeDb("moving a booking", () => {
  let org: TestOrg;
  let calendarId = "";
  let typeId = "";
  let sam = "";
  let jo = "";
  let route: typeof import("@/app/api/bookings/[id]/route");
  let jobFrom: typeof import("@/app/api/jobs/from/route");

  const book = async (start: Date, name: string) => {
    const { createBooking } = await import("@/lib/calendar/booking");
    return (await createBooking(org.dataId, { bookingTypeId: typeId, name, startsAt: start, source: "manual", ignoreRules: true })).booking.id;
  };
  const move = (id: string, start: Date, extra: { force?: boolean; moveJob?: boolean } = {}) =>
    api<MoveReply>(route.PATCH, `/api/bookings/${id}`, { method: "PATCH", json: { action: "reschedule", startsAt: start.toISOString(), ...extra }, params: { id } });
  const startOf = async (id: string) => new Date((await sqlOne<{ starts_at: string }>(`SELECT starts_at FROM bookings WHERE id = $1`, [id]))!.starts_at).toISOString();
  const codes = (r: { body: MoveReply }) => (r.body.warnings ?? []).map((w) => w.code);
  const leave = (staffId: string, on: string) => sql(`INSERT INTO leave_requests (id, user_id, staff_id, starts_on, ends_on, status) VALUES ($1, $2, $3, $4, $4, 'approved')`, [randomUUID(), org.dataId, staffId, on]);
  const jobRow = async (id: string) => (await sqlOne<{ scheduled_start: string; scheduled_end: string; reminder_sent_at: string | null }>(`SELECT scheduled_start, scheduled_end, reminder_sent_at FROM service_jobs WHERE id = $1`, [id]))!;

  beforeAll(async () => {
    org = await createTestOrg("move");
    setScope(org);
    route = await import("@/app/api/bookings/[id]/route");
    jobFrom = await import("@/app/api/jobs/from/route");
    const cal = await import("@/app/api/calendar/route");
    await api(cal.PATCH, "/api/calendar", { method: "PATCH", json: { timezone: "UTC", rules: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_minute: 8 * 60, end_minute: 18 * 60 })) }, expect: 200 });
    const { createStaff, StaffInputSchema } = await import("@/lib/workforce/staff");
    sam = (await createStaff(org.dataId, StaffInputSchema.parse({ display_name: "Sam" }))).id;
    jo = (await createStaff(org.dataId, StaffInputSchema.parse({ display_name: "Jo" }))).id;
    const bt = await import("@/app/api/calendar/booking-types/route");
    typeId = (await api<{ type: { id: string } }>(bt.POST, "/api/calendar/booking-types", { json: { name: "Visit", slug: "visit", duration_minutes: 60, min_notice_minutes: 0, max_days_ahead: 90 }, expect: 201 })).body.type.id;
    const { saveTypeConfig } = await import("@/lib/scheduling/availability");
    await saveTypeConfig(org.dataId, typeId, { staff_ids: [sam], staff_mode: "any" });
    calendarId = (await sqlOne<{ calendar_id: string }>(`SELECT calendar_id FROM booking_types WHERE id = $1`, [typeId]))!.calendar_id;
  });

  afterAll(async () => {
    setScope(null);
    if (org) await cleanupDataIds([org.dataId]);
  });

  it("asks before moving onto blocked time, then moves when told to", async () => {
    const id = await book(at(5, 10), "Blocked");
    await sql(`INSERT INTO calendar_blocks (id, calendar_id, starts_at, ends_at, reason) VALUES ($1, $2, $3, $4, 'Stocktake')`, [randomUUID(), calendarId, at(6, 9).toISOString(), at(6, 12).toISOString()]);
    const asked = await move(id, at(6, 10));
    expect(asked.status).toBe(409);
    expect(asked.body.error).toBe("confirm_move");
    expect(codes(asked)).toEqual(["blocked_time"]);
    expect(await startOf(id)).toBe(at(5, 10).toISOString());
    expect((await move(id, at(6, 10), { force: true })).status).toBe(200);
    expect(await startOf(id)).toBe(at(6, 10).toISOString());
  });

  it("asks before moving onto the assigned person's leave", async () => {
    const id = await book(at(8, 10), "Leave");
    await leave(sam, day(9));
    const asked = await move(id, at(9, 10));
    expect([asked.status, asked.body.error, codes(asked)]).toEqual([409, "confirm_move", ["on_leave"]]);
    expect(asked.body.warnings![0].message).toContain("Sam");
    expect(await startOf(id)).toBe(at(8, 10).toISOString());
    expect((await move(id, at(9, 10), { force: true })).status).toBe(200);
  });

  it("asks before moving outside opening hours when no rota is published", async () => {
    const id = await book(at(11, 10), "Late");
    const asked = await move(id, at(11, 19));
    expect([asked.status, codes(asked)]).toEqual([409, ["off_hours"]]);
    expect((await move(id, at(11, 19), { force: true })).status).toBe(200);
  });

  it("with a rota, a time without a shift asks and a time inside one does not", async () => {
    const id = await book(at(13, 10), "Rota");
    await sql(`INSERT INTO shifts (id, user_id, staff_id, starts_at, ends_at, status) VALUES ($1, $2, $3, $4, $5, 'published')`, [randomUUID(), org.dataId, sam, at(14, 8).toISOString(), at(14, 12).toISOString()]);
    const asked = await move(id, at(14, 14));
    expect([asked.status, codes(asked)]).toEqual([409, ["off_hours"]]);
    expect(asked.body.warnings![0].message).toContain("shift");
    expect((await move(id, at(14, 9))).status).toBe(200);
    await sql(`DELETE FROM shifts WHERE user_id = $1`, [org.dataId]);
  });

  it("still refuses a double-booking that falls on a leave day", async () => {
    const other = await book(at(16, 10), "Holder");
    const id = await book(at(17, 10), "Mover");
    await leave(sam, day(16));
    const r = await move(id, at(16, 10), { force: true });
    expect([r.status, r.body.error]).toEqual([409, "conflict"]);
    expect((await move(id, at(16, 10))).body.error).toBe("conflict");
    expect(await startOf(other)).toBe(at(16, 10).toISOString());
    expect(await startOf(id)).toBe(at(17, 10).toISOString());
  });

  it("moves the field job with the booking, so its reminder is due again", async () => {
    const id = await book(at(20, 10), "With job");
    const { job } = (await api<{ job: { id: string } }>(jobFrom.POST, "/api/jobs/from", { json: { kind: "booking", id }, expect: 201 })).body;
    await sql(`UPDATE service_jobs SET reminder_sent_at = NOW() WHERE id = $1`, [job.id]);
    // Half an hour later overlaps the job itself: the same visit is not a clash.
    const r = await move(id, at(20, 10, 30), { moveJob: true });
    expect(r.status).toBe(200);
    expect(r.body.job).toMatchObject({ id: job.id, moved: true });
    const after = await jobRow(job.id);
    expect(new Date(after.scheduled_start).toISOString()).toBe(at(20, 10, 30).toISOString());
    expect(new Date(after.scheduled_end).toISOString()).toBe(at(20, 11, 30).toISOString());
    expect(after.reminder_sent_at).toBeNull();

    // Unticked: the job keeps its time, and does not block the booking.
    const kept = await move(id, at(20, 11), {});
    expect(kept.status).toBe(200);
    expect(kept.body.job).toBeNull();
    expect(new Date((await jobRow(job.id)).scheduled_start).toISOString()).toBe(at(20, 10, 30).toISOString());
  });

  it("the assistant moves a booking the same way: it asks first, and only an approved override goes ahead", async () => {
    await import("@/lib/agents/tools/calendar");
    const { getTool, needsApproval } = await import("@/lib/agents/registry");
    const tool = getTool("calendar.reschedule")!;
    const ctx = { userId: org.dataId, runId: "t", agentId: null, autonomy: "auto" as const };
    const run = (input: Record<string, unknown>, approvedBy?: string) => tool.run(approvedBy ? { ...ctx, approvedBy } : ctx, tool.input.parse(input));
    const emails = async (id: string) => (await sql(`SELECT id FROM notification_outbox WHERE user_id = $1 AND data LIKE $2 AND data LIKE '%booking.rescheduled%' AND recipient LIKE '%@%'`, [org.dataId, `%${id}%`])).length;

    const id = await book(at(40, 10), "Assistant");
    await sql(`UPDATE bookings SET email = 'assistant@example.test' WHERE id = $1`, [id]);
    await leave(sam, day(41));
    await sql(`INSERT INTO calendar_blocks (id, calendar_id, starts_at, ends_at, reason) VALUES ($1, $2, $3, $4, 'Stocktake')`, [randomUUID(), calendarId, at(41, 9).toISOString(), at(41, 12).toISOString()]);
    const to = { booking_id: id, starts_at: at(41, 10).toISOString() };
    const asked = await run(to);
    expect(asked.ok).toBe(false);
    expect(asked.error).toContain("blocked");
    expect(asked.error).toContain("approved leave");
    // Setting override alone is not a yes: it pauses for a person even on "auto", and moves nothing unapproved.
    expect(needsApproval(tool, tool.input.parse(to), ctx)).toBe(false);
    expect(needsApproval(tool, tool.input.parse({ ...to, override: true }), ctx)).toBe(true);
    expect((await run({ ...to, override: true })).ok).toBe(false);
    expect(await startOf(id)).toBe(at(40, 10).toISOString());
    expect(await emails(id)).toBe(0);
    expect((await run({ ...to, override: true }, "manager")).ok).toBe(true);
    expect(await startOf(id)).toBe(at(41, 10).toISOString());
    expect(await emails(id)).toBe(1);

    // A double-booking stays refused, override or not.
    await book(at(42, 10), "In the way");
    const clash = await run({ booking_id: id, starts_at: at(42, 10).toISOString(), override: true }, "manager");
    expect([clash.ok, clash.error?.includes("cannot be overridden")]).toEqual([false, true]);
    expect(await startOf(id)).toBe(at(41, 10).toISOString());

    // The field job comes along unless told not to; told not to, the reply says it stayed.
    // (Off the leave day first: a job cannot be made while its person is away.)
    expect((await run({ booking_id: id, starts_at: at(45, 10).toISOString(), notify: false })).ok).toBe(true);
    const { job } = (await api<{ job: { id: string } }>(jobFrom.POST, "/api/jobs/from", { json: { kind: "booking", id }, expect: 201 })).body;
    const moved = await run({ booking_id: id, starts_at: at(43, 10).toISOString(), notify: false });
    expect([moved.ok, moved.summary.includes("moved with it")]).toEqual([true, true]);
    expect(new Date((await jobRow(job.id)).scheduled_start).toISOString()).toBe(at(43, 10).toISOString());
    const kept = await run({ booking_id: id, starts_at: at(44, 10).toISOString(), move_job: false, notify: false });
    expect([kept.ok, kept.summary.includes("was not moved")]).toEqual([true, true]);
    expect(new Date((await jobRow(job.id)).scheduled_start).toISOString()).toBe(at(43, 10).toISOString());
    expect(await emails(id)).toBe(1);
  });

  it("asks about the job's own people only when the job is to move", async () => {
    const id = await book(at(23, 10), "Two people");
    const { job } = (await api<{ job: { id: string } }>(jobFrom.POST, "/api/jobs/from", { json: { kind: "booking", id }, expect: 201 })).body;
    await sql(`UPDATE service_jobs SET assigned_staff_ids = $2 WHERE id = $1`, [job.id, JSON.stringify([sam, jo])]);
    await leave(jo, day(24));
    const asked = await move(id, at(24, 10), { moveJob: true });
    expect([asked.status, codes(asked)]).toEqual([409, ["on_leave"]]);
    expect(await startOf(id)).toBe(at(23, 10).toISOString());
    expect(new Date((await jobRow(job.id)).scheduled_start).toISOString()).toBe(at(23, 10).toISOString());
    const done = await move(id, at(24, 10), { moveJob: true, force: true });
    expect(done.body.job).toMatchObject({ moved: true });
    expect(new Date((await jobRow(job.id)).scheduled_start).toISOString()).toBe(at(24, 10).toISOString());
    await move(id, at(23, 10), { moveJob: true, force: true });
    expect((await move(id, at(24, 11))).status).toBe(200);
  });

  it("asks before the job moves onto other work of somebody only on the job", async () => {
    const id = await book(at(27, 10), "Busy helper");
    const { job } = (await api<{ job: { id: string } }>(jobFrom.POST, "/api/jobs/from", { json: { kind: "booking", id }, expect: 201 })).body;
    await sql(`UPDATE service_jobs SET assigned_staff_ids = $2 WHERE id = $1`, [job.id, JSON.stringify([sam, jo])]);
    await sql(
      `INSERT INTO service_jobs (id, user_id, number, title, priority, status, scheduled_start, scheduled_end, assigned_staff_ids, checklist, parts, labour_minutes, created_at, updated_at) VALUES ($1, $2, 'J-OTHER', 'Other work', 'normal', 'scheduled', $3, $4, $5, '[]', '[]', 0, NOW(), NOW())`,
      [randomUUID(), org.dataId, at(28, 10).toISOString(), at(28, 11).toISOString(), JSON.stringify([jo])]
    );
    const asked = await move(id, at(28, 10), { moveJob: true });
    expect([asked.status, codes(asked)]).toEqual([409, ["job_clash"]]);
    expect(asked.body.warnings![0].message).toContain("Jo");
  });

  it("a series move skips occurrences that need a yes unless forced", async () => {
    const { createAppointmentSeries, rescheduleSeries } = await import("@/lib/scheduling/series");
    const s = await createAppointmentSeries(org.dataId, { booking_type_id: typeId, name: "Weekly", freq: "weekly", start_date: day(31), start_minute: 10 * 60, count: 2 } as Parameters<typeof createAppointmentSeries>[1]);
    expect(s.created).toHaveLength(2);
    const later = at(31, 19).toISOString();
    const asked = await rescheduleSeries(org.dataId, s.seriesId, s.created[0].id, later);
    expect(asked.moved).toEqual([]);
    expect(asked.skipped).toHaveLength(2);
    expect((await rescheduleSeries(org.dataId, s.seriesId, s.created[0].id, later, { force: true })).moved).toHaveLength(2);
  });
});
