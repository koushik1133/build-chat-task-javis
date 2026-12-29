import { randomUUID } from "crypto";
import { isWorkspaceMember } from "@/lib/auth/members";
import { insertInBatches } from "@/lib/db/batch";
import { query, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { withTaskColumns } from "@/lib/tasks/columns";
import { localDay, shiftDays, workspaceTimezone } from "@/lib/tasks/repeat";
import { ProjectError, addDays, daysBetween, parseDependsOn, type DuplicateProjectInput, type ProjectDTO } from "./pure";
import { assertContact, listMembers, listMilestones, nextCode, requireProject } from "./store";

/**
 * Start a project from an existing one: its settings, milestones, people and tasks, all open again and moved to the new
 * start. Time, expenses, the quote and (unless chosen) the customer stay with the old project.
 */

/** Everything is written in one transaction, which may touch at most 3,000 rows. */
export const MAX_COPY_TASKS = 1000;
export const MAX_COPY_OTHER = 500;

export interface SourceTask {
  id: string;
  title: string;
  milestone_id: string | null;
  assignee_id: string | null;
  due_at: string | Date | null;
  priority: string | null;
  estimate_minutes: number | string | null;
  sort: number | string | null;
  depends_on: string | null;
  notes?: string | null;
  repeat_freq?: string | null;
  repeat_until?: string | null;
  repeat_parent_id?: string | null;
}

/** Pure: the day the old project counts from. Its start, or else the earliest date anywhere in it. */
export function anchorDay(project: Pick<ProjectDTO, "starts_on" | "due_on">, milestoneDays: ReadonlyArray<string | null>, taskDays: ReadonlyArray<string | null>): string | null {
  if (project.starts_on) return project.starts_on;
  const days = [project.due_on, ...milestoneDays, ...taskDays].filter((d): d is string => Boolean(d)).sort();
  return days[0] ?? null;
}

/**
 * Pure: which tasks to copy and the new id of each old one. A repeating task that was finished many times is a chain of
 * rows; only the first is copied, and links to the others lead to that one.
 */
export function planTaskIds(tasks: readonly SourceTask[], newId: () => string = randomUUID): { copies: SourceTask[]; idOf: Map<string, string> } {
  const byId = new Map(tasks.map((t) => [t.id, t] as const));
  const firstOf = (t: SourceTask): SourceTask => {
    const seen = new Set<string>([t.id]);
    let cur = t;
    for (;;) {
      const parent: SourceTask | undefined = cur.repeat_parent_id ? byId.get(cur.repeat_parent_id) : undefined;
      if (!parent || seen.has(parent.id)) return cur;
      seen.add(parent.id);
      cur = parent;
    }
  };
  const copies = tasks.filter((t) => firstOf(t).id === t.id);
  const idOf = new Map(copies.map((t) => [t.id, newId()] as const));
  for (const t of tasks) if (!idOf.has(t.id)) idOf.set(t.id, idOf.get(firstOf(t).id) as string);
  return { copies, idOf };
}

/** Pure: links between tasks, pointed at the copies. Links to tasks that were not copied are dropped. */
export function remapDependsOn(raw: string | null, self: string, idOf: ReadonlyMap<string, string>): string | null {
  const ids = [...new Set(parseDependsOn(raw).map((id) => idOf.get(id)))].filter((id): id is string => Boolean(id) && id !== self);
  return ids.length ? JSON.stringify(ids) : null;
}

async function sourceTasks(dataId: string, projectId: string): Promise<{ tasks: SourceTask[]; ready: boolean }> {
  return withTaskColumns(async (ready) => ({
    ready,
    tasks: await query<SourceTask>(
      `SELECT id::text AS id, title, milestone_id, assignee_id, due_at, priority, estimate_minutes, sort, depends_on${ready ? ", notes, repeat_freq, repeat_until::text AS repeat_until, repeat_parent_id" : ""}
         FROM tasks WHERE user_id = $1 AND project_id = $2 AND deleted_at IS NULL
        ORDER BY sort ASC NULLS LAST, created_at ASC, id ASC LIMIT ${MAX_COPY_TASKS + 1}`,
      [dataId, projectId]
    ),
  }));
}

export async function duplicateProject(dataId: string, projectId: string, input: DuplicateProjectInput, actorId: string | null = null): Promise<ProjectDTO> {
  const source = await requireProject(dataId, projectId);
  const contactId = input.contact_id ?? null;
  await assertContact(dataId, contactId);
  const [milestones, members, { tasks, ready }, timezone] = await Promise.all([listMilestones(dataId, projectId), listMembers(dataId, projectId), sourceTasks(dataId, projectId), workspaceTimezone(dataId)]);
  if (tasks.length > MAX_COPY_TASKS) throw new ProjectError(`This project has more than ${MAX_COPY_TASKS} tasks, which is too many to copy at once.`);
  if (milestones.length > MAX_COPY_OTHER || members.length > MAX_COPY_OTHER) throw new ProjectError(`This project has more than ${MAX_COPY_OTHER} milestones or people, which is too many to copy at once.`);

  // Only people who still work here are carried over.
  const active = new Set<string>();
  const activeStaff = new Set<string>();
  if (input.keep_assignees) {
    const ids = new Set([source.owner_member_id, ...members.map((m) => m.member_user_id), ...tasks.map((t) => t.assignee_id)].filter((v): v is string => Boolean(v)));
    for (const id of ids) if (await isWorkspaceMember(dataId, id)) active.add(id);
    if (members.some((m) => m.staff_id)) {
      const rows = await query<{ id: string }>(`SELECT id FROM staff_profiles WHERE user_id = $1 AND active = TRUE`, [dataId]).catch(() => []);
      for (const r of rows) activeStaff.add(r.id);
    }
  }
  const keep = (id: string | null) => (id && active.has(id) ? id : null);

  const { copies, idOf } = planTaskIds(tasks);
  const anchor = anchorDay(source, milestones.map((m) => m.due_on), copies.map((t) => (t.due_at ? localDay(new Date(t.due_at), timezone) : null)));
  const shift = anchor ? daysBetween(anchor, input.starts_on) : 0;
  const moveDay = (d: string | null | undefined) => (d ? addDays(d, shift) : null);

  const newProjectId = randomUUID();
  const code = await nextCode(dataId);
  const milestoneIds = new Map(milestones.map((m) => [m.id, randomUUID()] as const));
  // Rows made in one go would share a time; a millisecond apart keeps them in their old order.
  const base = Date.now() - copies.length - milestones.length;
  const at = (i: number) => new Date(base + i).toISOString();

  const milestoneRows = milestones.map((m, i) => [milestoneIds.get(m.id), dataId, newProjectId, m.name, moveDay(m.due_on), "open", m.sort, at(i)]);
  const memberRows = members
    .map((m) => ({ member: keep(m.member_user_id), staff: m.staff_id && activeStaff.has(m.staff_id) ? m.staff_id : null, role: m.role }))
    .filter((m) => m.member || m.staff)
    .map((m) => [randomUUID(), dataId, newProjectId, m.member, m.staff, m.role]);
  const taskCols = ["id", "user_id", "title", "project_id", "milestone_id", "assignee_id", "due_at", "priority", "estimate_minutes", "sort", "depends_on", "created_at"];
  if (ready) taskCols.push("notes", "repeat_freq", "repeat_until");
  const taskRows = copies.map((t, i) => {
    const id = idOf.get(t.id) as string;
    const row: unknown[] = [
      id, dataId, t.title, newProjectId, t.milestone_id ? milestoneIds.get(t.milestone_id) ?? null : null, keep(t.assignee_id),
      t.due_at ? shiftDays(new Date(t.due_at), shift, timezone).toISOString() : null, t.priority, t.estimate_minutes, t.sort, remapDependsOn(t.depends_on, id, idOf), at(milestones.length + i),
    ];
    if (ready) row.push(t.notes ?? null, t.repeat_freq ?? null, moveDay(t.repeat_until));
    return row;
  });

  await withRetry(() =>
    transaction(async (client) => {
      const run = (sql: string, params: unknown[]) => client.query(sql, params);
      await run(
        `INSERT INTO projects (id, user_id, name, code, description_md, contact_id, quote_id, status, starts_on, due_on, budget_minor, currency, billing_mode, hourly_rate_minor, owner_member_id, color)
         VALUES ($1, $2, $3, $4, $5, $6, NULL, 'planning', $7, $8, $9, $10, $11, $12, $13, $14)`,
        [newProjectId, dataId, input.name, code, source.description_md, contactId, input.starts_on, moveDay(source.due_on), source.budget_minor, source.currency, source.billing_mode, source.hourly_rate_minor, keep(source.owner_member_id) ?? actorId, source.color]
      );
      if (milestoneRows.length) await insertInBatches("project_milestones", ["id", "user_id", "project_id", "name", "due_on", "status", "sort", "created_at"], milestoneRows, 200, "", run);
      if (memberRows.length) await insertInBatches("project_members", ["id", "user_id", "project_id", "member_user_id", "staff_id", "role"], memberRows, 200, "", run);
      if (taskRows.length) await insertInBatches("tasks", taskCols, taskRows, 200, "", run);
    })
  );

  const project = await requireProject(dataId, newProjectId);
  void emitEvent(dataId, {
    type: "project.created",
    entity: "project",
    entityId: newProjectId,
    data: { name: project.name, code: project.code, status: project.status, contact_id: project.contact_id, quote_id: null, budget_minor: project.budget_minor, currency: project.currency, copied_from: projectId },
  });
  return project;
}
