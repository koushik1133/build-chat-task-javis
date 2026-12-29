import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), withRetry: (fn: () => unknown) => fn(), transaction: vi.fn(), isUndefinedColumn: () => false }));
vi.mock("@/lib/dsql", () => db);
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/auth/members", () => ({ isWorkspaceMember: vi.fn(async (_d: string, id: string) => id !== "gone") }));
vi.mock("@/lib/calendar/booking", () => ({ orgTimezone: async () => "UTC" }));

import { continueRepeat, nextDue, repeatProblem, repeatTaskId, setTaskDone } from "@/lib/tasks/repeat";
import { isUuid } from "@/lib/uuid";

const at = (due: string, freq: "daily" | "weekly" | "monthly", over: Partial<Parameters<typeof nextDue>[0]> = {}) => nextDue({ due: new Date(due), freq, timezone: "UTC", now: new Date(due), ...over });

describe("the next date", () => {
  it("steps by day, week and month", () => {
    expect(at("2026-03-05T09:00:00Z", "daily")?.due.toISOString()).toBe("2026-03-06T09:00:00.000Z");
    expect(at("2026-03-05T09:00:00Z", "weekly")?.due.toISOString()).toBe("2026-03-12T09:00:00.000Z");
    expect(at("2026-12-05T09:00:00Z", "monthly")?.due.toISOString()).toBe("2027-01-05T09:00:00.000Z");
  });

  it("comes back to the 31st after a short month", () => {
    const feb = at("2026-01-31T09:00:00Z", "monthly")!;
    expect(feb).toEqual({ due: new Date("2026-02-28T09:00:00Z"), day: 31 });
    expect(at("2026-02-28T09:00:00Z", "monthly", { day: feb.day })?.due.toISOString()).toBe("2026-03-31T09:00:00.000Z");
    // Moved by hand to the 20th: the old day no longer counts.
    expect(at("2026-02-20T09:00:00Z", "monthly", { day: 31 })?.due.toISOString()).toBe("2026-03-20T09:00:00.000Z");
  });

  it("keeps the local time when the clocks change", () => {
    expect(at("2026-03-07T14:00:00Z", "daily", { timezone: "America/New_York" })?.due.toISOString()).toBe("2026-03-08T13:00:00.000Z");
  });

  it("skips dates already gone, and finishing early does not repeat the same date", () => {
    expect(at("2020-01-01T09:00:00Z", "daily", { now: new Date("2026-03-05T10:00:00Z") })?.due.toISOString()).toBe("2026-03-06T09:00:00.000Z");
    expect(at("2020-01-31T09:00:00Z", "monthly", { now: new Date("2026-03-05T10:00:00Z") })?.due.toISOString()).toBe("2026-03-31T09:00:00.000Z");
    expect(at("2026-03-10T09:00:00Z", "weekly", { now: new Date("2026-03-01T00:00:00Z") })?.due.toISOString()).toBe("2026-03-17T09:00:00.000Z");
  });

  it("stops after the last day", () => {
    expect(at("2026-03-05T09:00:00Z", "weekly", { until: "2026-03-12" })).not.toBeNull();
    expect(at("2026-03-05T09:00:00Z", "weekly", { until: "2026-03-11" })).toBeNull();
  });

  it("explains a setting that cannot work", () => {
    expect(repeatProblem({ due_at: null, repeat_freq: "daily", repeat_until: null }, "UTC")).toMatch(/due date/);
    expect(repeatProblem({ due_at: "2026-03-05T09:00:00Z", repeat_freq: "daily", repeat_until: "2026-03-04" }, "UTC")).toMatch(/cannot end/);
    expect(repeatProblem({ due_at: null, repeat_freq: null, repeat_until: null }, "UTC")).toBeNull();
  });
});

describe("finishing a repeating task", () => {
  const row = { id: "t1", title: "Stock check", due_at: "2026-03-05T09:00:00Z", assignee_id: "gone", priority: "high", project_id: null, milestone_id: null, estimate_minutes: null, sort: null, notes: "Aisle 3", repeat_freq: "weekly", repeat_until: null, repeat_day: null };
  beforeEach(() => {
    db.query.mockReset().mockResolvedValue([]);
    db.queryOne.mockReset().mockResolvedValue(null);
  });

  it("makes one copy with an id that never changes", async () => {
    db.queryOne.mockResolvedValueOnce(row);
    db.query.mockResolvedValueOnce([{ id: "x" }]);
    const next = await continueRepeat("org", "t1", new Date("2026-03-05T10:00:00Z"));
    const [sql, params] = db.query.mock.calls[0];
    expect(sql).toContain("ON CONFLICT DO NOTHING");
    expect(next).toEqual({ id: repeatTaskId("org", "t1"), due_at: "2026-03-12T09:00:00.000Z" });
    expect(isUuid(next?.id)).toBe(true);
    // Somebody who left is not given the next one.
    expect(params.slice(1, 6)).toEqual(["org", "Stock check", "2026-03-12T09:00:00.000Z", null, "high"]);
    db.queryOne.mockResolvedValueOnce(row);
    expect(await continueRepeat("org", "t1", new Date("2026-03-05T10:00:00Z"))).toBeNull();
  });

  it("only a real change from open to done counts", async () => {
    db.queryOne.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "t1", title: "Stock check", done: true });
    expect((await setTaskDone("org", "t1", true))?.next).toBeNull();
    expect(db.queryOne.mock.calls[0][0]).toContain("AND done = FALSE");
    expect(db.query).not.toHaveBeenCalled();
  });

  it("opens the task again when the next one cannot be saved", async () => {
    db.queryOne.mockResolvedValueOnce(row);
    db.query.mockRejectedValueOnce(new Error("db down"));
    await expect(continueRepeat("org", "t1")).rejects.toThrow("db down");
    expect(db.query.mock.calls[1][0]).toContain("SET done = FALSE");
  });
});
