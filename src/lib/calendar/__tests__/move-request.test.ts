import { describe, expect, it, vi } from "vitest";
import { canMoveJob, moveNotice, requestMove, type MoveWarning } from "../move-request";
import { insideWeeklyHours } from "../move-checks";

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const warnings: MoveWarning[] = [{ code: "on_leave", message: "Sam is on approved leave then." }];
const move = { startsAt: "2026-12-30T10:00:00.000Z", moveJob: true };

describe("requestMove", () => {
  it("asks on confirm_move and sends force only after a yes", async () => {
    const send = vi.fn()
      .mockResolvedValueOnce(reply(409, { error: "confirm_move", warnings }))
      .mockResolvedValueOnce(reply(200, { job: { id: "j", number: "J-1", moved: true } }));
    const ask = vi.fn(async () => true);
    expect(await requestMove(send, move, ask)).toEqual({ job: { id: "j", number: "J-1", moved: true } });
    expect(ask).toHaveBeenCalledWith(warnings);
    expect(send.mock.calls.map((c) => c[0])).toEqual([
      { action: "reschedule", ...move },
      { action: "reschedule", ...move, force: true },
    ]);
  });

  it("keeps the old time on a no", async () => {
    const send = vi.fn().mockResolvedValue(reply(409, { error: "confirm_move", warnings }));
    expect(await requestMove(send, move, async () => false)).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("reports a clash as an error without asking", async () => {
    const send = vi.fn().mockResolvedValue(reply(409, { error: "conflict", detail: "That time is already taken." }));
    const ask = vi.fn(async () => true);
    await expect(requestMove(send, move, ask)).rejects.toThrow("That time is already taken.");
    expect(ask).not.toHaveBeenCalled();
  });
});

describe("moving the field job", () => {
  it("is offered only for a job with a time still to come", () => {
    expect(canMoveJob({ status: "scheduled" })).toBe(true);
    for (const status of ["unscheduled", "en_route", "on_site", "completed", "invoiced"]) expect(canMoveJob({ status })).toBe(false);
    expect(canMoveJob(null)).toBe(false);
  });

  it("says whether the job moved", () => {
    const job = { number: "J-1", status: "scheduled" };
    expect(moveNotice({ hasEmail: true, job, jobMove: { id: "j", number: "J-1", moved: true } })).toMatchObject({ tone: "success", text: expect.stringContaining("Job J-1 moved with it.") });
    expect(moveNotice({ hasEmail: true, job, jobMove: null })).toMatchObject({ tone: "warn", text: expect.stringContaining("was not moved") });
    expect(moveNotice({ hasEmail: true, job, jobMove: { id: "j", number: "J-1", moved: false, error: "Unknown or inactive staff member" } })).toMatchObject({ tone: "warn", text: expect.stringContaining("could not be moved (Unknown or inactive staff member)") });
    expect(moveNotice({ hasEmail: false, job: { number: "J-1", status: "unscheduled" }, jobMove: null }).tone).toBe("success");
  });
});

describe("insideWeeklyHours", () => {
  // 2026-12-28 is a Monday.
  const rules = [{ weekday: 1, start_minute: 9 * 60, end_minute: 12 * 60 }, { weekday: 1, start_minute: 12 * 60, end_minute: 1440 }, { weekday: 2, start_minute: 0, end_minute: 60 }];
  const inside = (from: string, to: string, tz = "UTC") => insideWeeklyHours(rules, new Date(from), new Date(to), tz);

  it("covers windows that join, including over midnight", () => {
    expect(inside("2026-12-28T11:30:00Z", "2026-12-28T12:30:00Z")).toBe(true);
    expect(inside("2026-12-28T23:30:00Z", "2026-12-29T00:30:00Z")).toBe(true);
  });

  it("is false when any part falls outside, read in the calendar's zone", () => {
    expect(inside("2026-12-28T08:30:00Z", "2026-12-28T09:30:00Z")).toBe(false);
    expect(inside("2026-12-29T00:30:00Z", "2026-12-29T01:30:00Z")).toBe(false);
    expect(inside("2026-12-28T10:00:00Z", "2026-12-28T11:00:00Z", "Asia/Kolkata")).toBe(true);
    expect(inside("2026-12-28T02:00:00Z", "2026-12-28T03:00:00Z", "Asia/Kolkata")).toBe(false);
  });
});
