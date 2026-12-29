import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), isUndefinedColumn: () => false, withRetry: (fn: () => unknown) => fn(), transaction: vi.fn() }));
vi.mock("@/lib/dsql", () => db);
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/table-exists", () => ({ tableExists: async () => true }));

import { updateProjectTask } from "@/lib/projects/store";

const row = { id: "t1", title: "Fit door", done: false, project_id: null, milestone_id: null, assignee_id: null, due_at: new Date("2026-03-05T09:00:20Z"), priority: "high", estimate_minutes: null, sort: null, depends_on: null, created_at: "2026-03-01T00:00:00Z", notes: null, repeat_freq: null, repeat_until: null };

describe("saving a task from its window", () => {
  beforeEach(() => {
    db.query.mockReset().mockResolvedValue([{ id: "t1" }]);
    db.queryOne.mockReset().mockResolvedValue(row);
  });

  it("does not ask for another overdue notice when the due date is sent back unchanged", async () => {
    await updateProjectTask("org", "t1", { due_at: "2026-03-05T09:00:20.000Z", notes: "Left-hand hinge" });
    const [sql, params] = db.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("notes = $4");
    expect(sql).not.toContain("overdue_notified_at");
    expect(params).toEqual(["t1", "org", "2026-03-05T09:00:20.000Z", "Left-hand hinge"]);
  });

  it("does when the due date moves", async () => {
    await updateProjectTask("org", "t1", { due_at: "2026-03-06T09:00:00.000Z" });
    expect((db.query.mock.calls[0] as [string])[0]).toContain("overdue_notified_at = NULL");
  });
});
