import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), withRetry: (fn: () => unknown) => fn(), transaction: vi.fn(), isUndefinedColumn: () => false }));
vi.mock("@/lib/dsql", () => db);
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/auth/members", () => ({ isWorkspaceMember: async (_d: string, id: string) => id !== "gone" }));
vi.mock("@/lib/calendar/booking", () => ({ orgTimezone: async () => "America/New_York" }));

import { anchorDay, duplicateProject, MAX_COPY_TASKS, planTaskIds, remapDependsOn, type SourceTask } from "@/lib/projects/duplicate";

const task = (id: string, over: Partial<SourceTask> = {}): SourceTask => ({ id, title: id, milestone_id: null, assignee_id: null, due_at: null, priority: null, estimate_minutes: null, sort: null, depends_on: null, ...over });
const project = { id: "p1", name: "Fit-out", code: "PRJ-001", description_md: "d", contact_id: "c1", contact_name: "Ada", quote_id: "q1", status: "done", starts_on: "2026-03-01", due_on: "2026-03-31", budget_minor: "5000", currency: "GBP", billing_mode: "fixed", hourly_rate_minor: 0, owner_member_id: "gone", color: null, archived_at: "2026-04-01", created_at: "2026-01-01", updated_at: "2026-01-01" };

describe("copying a project", () => {
  let tasks: SourceTask[];
  let found: boolean;
  const writes: Array<{ sql: string; params: unknown[] }> = [];
  beforeEach(() => {
    writes.length = 0;
    found = true;
    tasks = [task("t1", { due_at: "2026-03-06T14:00:00Z", assignee_id: "gone", milestone_id: "m1" }), task("t2", { depends_on: '["t1","elsewhere"]', assignee_id: "ana" })];
    db.queryOne.mockReset().mockImplementation(async (sql: string) => (sql.includes("FROM projects p") ? (found ? project : null) : sql.includes("COUNT(*)") ? { n: "4" } : null));
    db.query.mockReset().mockImplementation(async (sql: string) => {
      if (sql.includes("FROM project_milestones")) return [{ id: "m1", project_id: "p1", name: "Start", due_on: "2026-03-10", status: "done", sort: 0, completed_at: "2026-03-10", created_at: "2026-01-01" }];
      if (sql.includes("FROM project_members")) return [{ id: "x", project_id: "p1", member_user_id: "gone", staff_id: null, role: "lead", created_at: "2026-01-01" }, { id: "y", project_id: "p1", member_user_id: "ana", staff_id: null, role: "member", created_at: "2026-01-01" }];
      if (sql.includes("FROM tasks")) return tasks;
      return [];
    });
    db.transaction.mockReset().mockImplementation(async (fn: (c: unknown) => Promise<void>) => fn({ query: async (sql: string, params: unknown[]) => void writes.push({ sql, params }) }));
  });
  const input = { name: "Next one", starts_on: "2026-03-08", keep_assignees: true };

  it("moves dates by whole days, starts open, and leaves out the quote, the customer and people who left", async () => {
    await duplicateProject("org", "p1", input, "me");
    const [p, m, people, t] = writes;
    expect(p.params.slice(1)).toEqual(["org", "Next one", "PRJ-005", "d", null, "2026-03-08", "2026-04-07", 5000, "GBP", "fixed", 0, "me", null]);
    expect(p.sql).toContain("NULL, 'planning'");
    expect(m.params.slice(3, 6)).toEqual(["Start", "2026-03-17", "open"]);
    expect(people.params).toHaveLength(6);
    expect(people.params[3]).toBe("ana");
    // Nine in the morning in New York before and after the clocks change.
    expect(t.params[6]).toBe("2026-03-13T13:00:00.000Z");
    expect(t.params[5]).toBeNull();
    expect(t.params[4]).toBe(m.params[0]);
    expect(t.sql).not.toMatch(/done|overdue/);
    const width = t.params.length / 2;
    expect(t.params[width + 10]).toBe(JSON.stringify([t.params[0]]));
    expect(t.params[width + 5]).toBe("ana");
    expect(writes).toHaveLength(4);
  });

  it("drops everybody when asked", async () => {
    await duplicateProject("org", "p1", { ...input, keep_assignees: false }, "me");
    expect(writes.some((w) => w.sql.includes("project_members"))).toBe(false);
    expect(writes.some((w) => w.params.includes("ana"))).toBe(false);
  });

  it("refuses another workspace's project and one that is too large, writing nothing", async () => {
    tasks = Array.from({ length: MAX_COPY_TASKS + 1 }, (_, i) => task(`t${i}`));
    await expect(duplicateProject("org", "p1", input)).rejects.toMatchObject({ status: 400 });
    found = false;
    await expect(duplicateProject("org", "p1", input)).rejects.toMatchObject({ status: 404 });
    expect(writes).toHaveLength(0);
  });

  it("copies a repeating task once, however often it was finished", () => {
    let n = 0;
    const { copies, idOf } = planTaskIds([task("a", { repeat_freq: "weekly" }), task("b", { repeat_parent_id: "a" }), task("c", { repeat_parent_id: "b" }), task("d", { repeat_parent_id: "deleted" })], () => `n${++n}`);
    expect(copies.map((t) => t.id)).toEqual(["a", "d"]);
    expect(idOf.get("c")).toBe("n1");
    expect(remapDependsOn('["b","c","zz"]', "n2", idOf)).toBe('["n1"]');
    expect(remapDependsOn('["b"]', "n1", idOf)).toBeNull();
  });

  it("counts from the earliest date when there is no start", () => {
    expect(anchorDay({ starts_on: null, due_on: "2026-05-01" }, ["2026-04-02", null], ["2026-04-09"])).toBe("2026-04-02");
    expect(anchorDay({ starts_on: null, due_on: null }, [], [])).toBeNull();
  });
});
