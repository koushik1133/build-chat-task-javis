/**
 * Tasks end-to-end: who can be picked → repeating tasks through all four "done" paths → notes and comments →
 * copying a project → importing a task list twice.
 */
import { randomUUID } from "crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";
import { ProjectInputSchema, type ProjectDTO, type ProjectTaskDTO } from "@/lib/projects/pure";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

describeDb("tasks: repeat, comments, copy, import", () => {
  let org: TestOrg;
  let other: TestOrg;
  let ana: string;

  const member = async (o: TestOrg, status: string, email: string) => {
    const id = `itest-${randomUUID()}`;
    await sql(`INSERT INTO memberships (id, org_id, user_id, invited_email, role, status) VALUES ($1, $2, $3, $4, 'member', $5)`, [randomUUID(), o.orgId, id, email, status]);
    return id;
  };
  const copiesOf = (id: string) => sql<{ id: string; done: boolean; due_at: Date }>(`SELECT id::text AS id, done, due_at FROM tasks WHERE user_id = $1 AND repeat_parent_id = $2`, [org.dataId, id]);
  const repeating = async (title: string) => {
    const { createTask } = await import("@/lib/tasks/store");
    return createTask(org.dataId, { title, due_at: new Date(Date.now() + 3_600_000).toISOString(), repeat_freq: "weekly" });
  };

  beforeAll(async () => {
    org = await createTestOrg("tasks");
    other = await createTestOrg("tasks-other");
    ana = await member(org, "active", "ana@example.test");
    setScope(org);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId, other.dataId]);
  });

  it("lists only the active people of this workspace", async () => {
    const invited = await member(org, "invited", "invited@example.test");
    const removed = await member(org, "removed", "removed@example.test");
    const stranger = await member(other, "active", "stranger@example.test");
    const route = await import("@/app/api/team/assignees/route");
    setScope(org, { role: "member", userId: ana, email: "ana@example.test" });
    const r = await api<{ assignees: Array<{ userId: string }> }>(route.GET, "/api/team/assignees", { expect: 200 });
    const ids = r.body.assignees.map((a) => a.userId);
    expect(ids).toEqual(expect.arrayContaining([org.userId, ana]));
    for (const id of [invited, removed, stranger]) expect(ids).not.toContain(id);
    setScope(org, { role: "member", userId: ana, can: () => false });
    await api(route.GET, "/api/team/assignees", { expect: 403 });
    setScope(org);
  });

  it("makes exactly one next task on every path, however often it is finished", async () => {
    const { updateTask } = await import("@/lib/tasks/store");
    const { updateProjectTask } = await import("@/lib/projects/store");
    const { runCrewAction } = await import("@/lib/crew");
    await import("@/lib/agents/tools/tasks");
    const { getTool } = await import("@/lib/agents/registry");
    const complete = getTool("tasks.complete");
    const paths: Record<string, (id: string, done: boolean) => Promise<unknown>> = {
      tasks: (id, done) => updateTask(org.dataId, id, { done }),
      projects: (id, done) => updateProjectTask(org.dataId, id, { done }),
      crew: (taskId, done) => runCrewAction({ user_id: org.dataId, staff_id: null, label: null } as unknown as Parameters<typeof runCrewAction>[0], { action: "complete_task", taskId, done }),
      // The assistant can only finish a task, so it is reopened from the Tasks screen.
      assistant: (id, done) => (done ? complete!.run({ userId: org.dataId } as Parameters<NonNullable<typeof complete>["run"]>[0], { id }) : updateTask(org.dataId, id, { done })),
    };
    for (const [name, finish] of Object.entries(paths)) {
      const t = await repeating(`Repeat via ${name}`);
      await finish(t.id, true);
      await finish(t.id, true);
      await finish(t.id, false);
      await finish(t.id, true);
      const next = await copiesOf(t.id);
      expect(next, name).toHaveLength(1);
      expect(next[0].done).toBe(false);
      expect(Math.round((next[0].due_at.getTime() - Date.parse(t.due_at as string)) / 86_400_000)).toBe(7);
    }
  });

  it("two people finishing at once still make one next task", async () => {
    const { updateTask } = await import("@/lib/tasks/store");
    const t = await repeating("Race");
    await Promise.all([updateTask(org.dataId, t.id, { done: true }), updateTask(org.dataId, t.id, { done: true })]);
    expect(await copiesOf(t.id)).toHaveLength(1);
  });

  it("notes and comments: tenancy, roles, order, and gone with the task", async () => {
    const tasks = await import("@/app/api/tasks/route");
    const one = await import("@/app/api/tasks/[id]/route");
    const list = await import("@/app/api/tasks/[id]/comments/route");
    const single = await import("@/app/api/tasks/[id]/comments/[commentId]/route");
    const made = await api<{ task: { id: string } }>(tasks.POST, "/api/tasks", { json: { title: "Fit door", notes: "Left-hand hinge", assignee_id: ana } });
    const id = made.body.task.id;
    const at = `/api/tasks/${id}/comments`;
    expect((await api<{ task: ProjectTaskDTO }>(one.GET, `/api/tasks/${id}`, { params: { id }, expect: 200 })).body.task.notes).toBe("Left-hand hinge");

    const first = await api<{ comment: { id: string } }>(list.POST, at, { params: { id }, json: { body: "First" }, expect: 201 });
    setScope(org, { role: "member", userId: ana });
    const second = await api<{ comment: { id: string } }>(list.POST, at, { params: { id }, json: { body: "Second" }, expect: 201 });
    const seen = await api<{ comments: Array<{ body: string; can_delete: boolean }> }>(list.GET, at, { params: { id }, expect: 200 });
    expect(seen.body.comments.map((c) => [c.body, c.can_delete])).toEqual([["First", false], ["Second", true]]);
    await api(single.DELETE, `${at}/x`, { method: "DELETE", params: { id, commentId: first.body.comment.id }, expect: 403 });

    setScope(org, { role: "viewer", userId: "itest-viewer" });
    await api(list.GET, at, { params: { id }, expect: 200 });
    await api(list.POST, at, { params: { id }, json: { body: "No" }, expect: 403 });
    setScope(other);
    await api(one.GET, `/api/tasks/${id}`, { params: { id }, expect: 404 });
    await api(list.GET, at, { params: { id }, expect: 404 });
    await api(list.POST, at, { params: { id }, json: { body: "No" }, expect: 404 });

    setScope(org);
    await api(single.DELETE, `${at}/x`, { method: "DELETE", params: { id, commentId: second.body.comment.id }, expect: 200 });
    const { deleteTask } = await import("@/lib/tasks/store");
    expect(await deleteTask(org.dataId, id)).toBe(true);
    expect(await sql(`SELECT id FROM task_comments WHERE user_id = $1 AND task_id = $2`, [org.dataId, id])).toHaveLength(0);
  });

  it("copies an archived project with its links and moved dates, and no costs", async () => {
    const { createProject, createProjectTask, createMilestone, updateProjectTask } = await import("@/lib/projects/store");
    const source = await createProject(org.dataId, ProjectInputSchema.parse({ name: "Fit-out", starts_on: "2026-03-01", due_on: "2026-03-31", budget_minor: 5000 }));
    const milestone = await createMilestone(org.dataId, source.id, { name: "Start", due_on: "2026-03-10" });
    const a = await createProjectTask(org.dataId, source.id, { title: "Measure", due_at: "2026-03-05T09:00:00.000Z", assignee_id: ana, milestone_id: milestone.id });
    const b = await createProjectTask(org.dataId, source.id, { title: "Build", depends_on: [a.id] });
    await updateProjectTask(org.dataId, a.id, { done: true });
    await sql(`UPDATE projects SET archived_at = NOW(), status = 'done' WHERE id = $1 AND user_id = $2`, [source.id, org.dataId]);

    const route = await import("@/app/api/projects/[id]/duplicate/route");
    const url = `/api/projects/${source.id}/duplicate`;
    const json = { name: "Fit-out 2", starts_on: "2026-04-01" };
    const r = await api<{ project: ProjectDTO }>(route.POST, url, { params: { id: source.id }, json, expect: 201 });
    const p = r.body.project;
    expect(p).toMatchObject({ name: "Fit-out 2", status: "planning", starts_on: "2026-04-01", due_on: "2026-05-01", archived_at: null, quote_id: null, contact_id: null });
    expect(p.code).not.toBe(source.code);
    const rows = await sql<{ id: string; title: string; done: boolean; due_at: Date | null; depends_on: string | null; assignee_id: string | null; milestone_id: string | null }>(
      `SELECT id::text AS id, title, done, due_at, depends_on, assignee_id, milestone_id FROM tasks WHERE user_id = $1 AND project_id = $2 ORDER BY created_at`,
      [org.dataId, p.id]
    );
    expect(rows.map((t) => [t.title, t.done])).toEqual([["Measure", false], ["Build", false]]);
    expect(rows[0].due_at?.toISOString().slice(0, 10)).toBe("2026-04-05");
    expect(rows[0].assignee_id).toBe(ana);
    expect(rows[0].milestone_id).not.toBe(milestone.id);
    expect(JSON.parse(rows[1].depends_on as string)).toEqual([rows[0].id]);
    expect([a.id, b.id]).not.toContain(rows[0].id);
    expect(await sqlOne(`SELECT id FROM time_entries WHERE user_id = $1 AND project_id = $2`, [org.dataId, p.id])).toBeNull();

    setScope(other);
    await api(route.POST, url, { params: { id: source.id }, json, expect: 404 });
    setScope(org, { role: "viewer", userId: "itest-viewer" });
    await api(route.POST, url, { params: { id: source.id }, json, expect: 403 });
    setScope(org);
  });

  it("imports a dated task list once", async () => {
    const run = await import("@/app/api/import/run/route");
    const csv = ["Task,Due Date,Priority,Assignee", "Import payroll,2026-03-05,Medium,ana@example.test", "Import payroll,2026-04-05,P1,nobody@example.test"].join("\n");
    const json = { csv, target: "tasks", mapping: { title: "Task", due_at: "Due Date", priority: "Priority", assignee: "Assignee" }, dryRun: false };
    type Result = { inserted: number; errors: Array<{ field?: string }> };
    const first = await api<Result>(run.POST, "/api/import/run", { json, expect: 200 });
    expect(first.body.inserted).toBe(2);
    expect(first.body.errors.map((e) => e.field)).toEqual(["assignee"]);
    const saved = await sql<{ priority: string; assignee_id: string | null }>(`SELECT priority, assignee_id FROM tasks WHERE user_id = $1 AND title = 'Import payroll' ORDER BY due_at`, [org.dataId]);
    expect(saved).toEqual([{ priority: "normal", assignee_id: ana }, { priority: "urgent", assignee_id: null }]);
    expect((await api<Result>(run.POST, "/api/import/run", { json, expect: 200 })).body.inserted).toBe(0);
  });
});
