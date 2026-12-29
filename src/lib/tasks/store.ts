import { isWorkspaceMember } from "@/lib/auth/members";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { notifyAssigned } from "@/lib/notifications/assigned";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { tableExists } from "@/lib/table-exists";
import { TASK_UPGRADE_MESSAGE, withTaskColumns } from "./columns";
import { continueRepeat, repeatProblem, workspaceTimezone } from "./repeat";
import { isTaskRepeat, type TaskRepeat } from "./repeat.shared";

/**
 * Tasks data layer shared by the in-app route and the public API. Emits
 * `task.created` on insert. Phase 8 added `due_at`, `assignee_id` (a member
 * user id) and `priority` (low|normal|high|urgent); Projects build on these
 * exact column names.
 */

export const TASK_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export function isTaskPriority(v: unknown): v is TaskPriority {
  return typeof v === "string" && (TASK_PRIORITIES as readonly string[]).includes(v);
}

/**
 * Stored → canonical priority. The projects module writes `medium` for the
 * same tier this module calls `normal`; both spellings live in `tasks.priority`,
 * so readers map rather than fall back to the default.
 */
export function normaliseTaskPriority(v: unknown): TaskPriority {
  if (v === "medium") return "normal";
  return isTaskPriority(v) ? v : "normal";
}

export interface TaskRow {
  id: string;
  title: string;
  done: boolean;
  chat_id: string | null;
  due_at: string | Date | null;
  assignee_id: string | null;
  priority: string | null;
  created_at: string | Date;
  notes?: string | null;
  repeat_freq?: string | null;
  /** YYYY-MM-DD */
  repeat_until?: string | null;
}

export interface TaskDTO {
  id: string;
  title: string;
  done: boolean;
  chat_id: string | null;
  due_at: string | null;
  assignee_id: string | null;
  priority: TaskPriority;
  /** True when open and past due (computed server side so clients agree with the home tile). */
  overdue: boolean;
  notes: string | null;
  /** How often it comes back once finished; null for a one-off. */
  repeat_freq: TaskRepeat | null;
  /** Last day (YYYY-MM-DD) a repeat may fall on; null for no end. */
  repeat_until: string | null;
  created_at: string;
}

/**
 * `tasks.created_at` is TIMESTAMP (no zone); read it through `AT TIME ZONE 'UTC'`
 * so cursors (ISO/UTC) and the column compare in the same frame.
 */
export const TASK_TS = "(created_at AT TIME ZONE 'UTC')";
const COLS = `id::text AS id, title, done, chat_id::text AS chat_id, due_at, assignee_id, priority, ${TASK_TS} AS created_at`;
const EXTRA_COLS = `, notes, repeat_freq, repeat_until::text AS repeat_until`;
const colsFor = (ready: boolean) => (ready ? COLS + EXTRA_COLS : COLS);

function iso(v: string | Date | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

/** Pure: open + due in the past. */
export function isOverdue(t: { done: boolean; due_at: string | Date | null }, now: Date = new Date()): boolean {
  if (t.done || !t.due_at) return false;
  const due = t.due_at instanceof Date ? t.due_at.getTime() : Date.parse(t.due_at);
  return Number.isFinite(due) && due < now.getTime();
}

export function toTaskDTO(r: TaskRow, now: Date = new Date()): TaskDTO {
  return {
    id: String(r.id),
    title: r.title,
    done: Boolean(r.done),
    chat_id: r.chat_id,
    due_at: iso(r.due_at),
    assignee_id: r.assignee_id ?? null,
    priority: normaliseTaskPriority(r.priority),
    overdue: isOverdue(r, now),
    notes: r.notes ?? null,
    repeat_freq: isTaskRepeat(r.repeat_freq) ? r.repeat_freq : null,
    repeat_until: r.repeat_until ?? null,
    created_at: iso(r.created_at) ?? String(r.created_at),
  };
}

export interface ListTasksOpts {
  done?: boolean | null;
  assigneeId?: string | null;
  overdue?: boolean;
  limit?: number;
  cursor?: Cursor | null;
}

export async function listTasks(dataId: string, opts: ListTasksOpts = {}): Promise<TaskDTO[]> {
  const params: unknown[] = [dataId];
  let sql = ` FROM tasks WHERE user_id = $1`;
  if (opts.done === true || opts.done === false) {
    params.push(opts.done);
    sql += ` AND done = $${params.length}`;
  }
  if (opts.assigneeId) {
    params.push(opts.assigneeId);
    sql += ` AND assignee_id = $${params.length}`;
  }
  if (opts.overdue) sql += ` AND done = FALSE AND due_at IS NOT NULL AND due_at < NOW()`;
  sql += keysetClause(opts.cursor, params, { col: TASK_TS });
  params.push(Math.min(Math.max(opts.limit ?? 50, 1), 501));
  sql += ` ORDER BY ${keysetOrder("", TASK_TS)} LIMIT $${params.length}`;
  const rows = await withTaskColumns((ready) => query<TaskRow>(`SELECT ${colsFor(ready)}${sql}`, params));
  return rows.map((r) => toTaskDTO(r));
}

export async function getTask(dataId: string, id: string): Promise<TaskDTO | null> {
  const row = await withTaskColumns((ready) => queryOne<TaskRow>(`SELECT ${colsFor(ready)} FROM tasks WHERE id::text = $1 AND user_id = $2`, [id, dataId]));
  return row ? toTaskDTO(row) : null;
}

export interface TaskCreateInput {
  title: string;
  due_at?: string | null;
  assignee_id?: string | null;
  priority?: TaskPriority | null;
  chat_id?: string | null;
  notes?: string | null;
  repeat_freq?: TaskRepeat | null;
  repeat_until?: string | null;
}

export class TaskInputError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "TaskInputError";
  }
}

async function assertAssignee(dataId: string, assigneeId: string | null | undefined): Promise<void> {
  if (!assigneeId) return;
  if (!(await isWorkspaceMember(dataId, assigneeId))) throw new TaskInputError("assignee_id is not a member of this workspace");
}

/** Where a notice about a task leads: its project when it has one, otherwise the task opened on the Tasks page. */
export function taskHref(t: { id: string; project_id?: string | null }): string {
  return t.project_id ? `/projects/${encodeURIComponent(t.project_id)}?tab=tasks` : `/tasks?task=${encodeURIComponent(t.id)}`;
}

/** `actorId` is the person doing it; somebody who gives a task to themselves is not told about it. */
export async function createTask(dataId: string, input: TaskCreateInput, source: string = "api", actorId: string | null = null): Promise<TaskDTO> {
  await assertAssignee(dataId, input.assignee_id);
  const repeat = input.repeat_freq ? { due_at: input.due_at ?? null, repeat_freq: input.repeat_freq, repeat_until: input.repeat_until ?? null } : null;
  if (repeat) await assertRepeat(dataId, repeat);
  const cols = ["user_id", "title", "due_at", "assignee_id", "priority", "chat_id"];
  const params: unknown[] = [dataId, input.title.trim(), input.due_at ?? null, input.assignee_id ?? null, input.priority ?? "normal", input.chat_id ?? null];
  const add = (col: string, v: unknown) => {
    cols.push(col);
    params.push(v);
  };
  if (input.notes?.trim()) add("notes", input.notes.trim());
  if (repeat) {
    add("repeat_freq", repeat.repeat_freq);
    add("repeat_until", repeat.repeat_until);
  }
  const row = await withTaskColumns((ready) => {
    if (!ready && cols.length > 6) throw new TaskInputError(TASK_UPGRADE_MESSAGE);
    return queryOne<TaskRow>(`INSERT INTO tasks (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING ${colsFor(ready)}`, params);
  });
  if (!row) throw new Error("Insert returned no row");
  void emitEvent(dataId, {
    type: "task.created",
    entity: "task",
    entityId: String(row.id),
    data: { title: row.title, source, due_at: iso(row.due_at), assignee_id: row.assignee_id ?? null, priority: row.priority ?? "normal" },
  });
  // A contract reminder tells the same person about the same thing itself.
  if (row.assignee_id && source !== "contracts") await notifyAssigned(dataId, { kind: "task", title: row.title, href: taskHref({ id: String(row.id) }), assigneeId: row.assignee_id, actorId: actorId ?? source });
  return toTaskDTO(row);
}

async function assertRepeat(dataId: string, t: { due_at: string | Date | null; repeat_freq: string | null; repeat_until: string | null }): Promise<void> {
  const problem = repeatProblem(t, t.due_at && t.repeat_until ? await workspaceTimezone(dataId) : "UTC");
  if (problem) throw new TaskInputError(problem);
}

export interface TaskPatchInput {
  title?: string;
  done?: boolean;
  due_at?: string | null;
  assignee_id?: string | null;
  priority?: TaskPriority;
  notes?: string | null;
  repeat_freq?: TaskRepeat | null;
  repeat_until?: string | null;
}

interface BeforeRow {
  assignee_id: string | null;
  project_id: string | null;
  due_at: string | Date | null;
  repeat_freq?: string | null;
  repeat_until?: string | null;
}

export async function updateTask(dataId: string, id: string, patch: TaskPatchInput, actorId: string | null = null): Promise<TaskDTO> {
  await assertAssignee(dataId, patch.assignee_id);
  const touchesRepeat = patch.repeat_freq !== undefined || patch.repeat_until !== undefined;
  // The saved task is read first only when the change depends on it: who had it, and whether it repeats.
  let before: BeforeRow | null = null;
  if (patch.assignee_id || patch.due_at === null || touchesRepeat) {
    before = await withTaskColumns((ready) =>
      queryOne<BeforeRow>(`SELECT assignee_id, project_id, due_at${ready ? ", repeat_freq, repeat_until::text AS repeat_until" : ""} FROM tasks WHERE id::text = $1 AND user_id = $2`, [id, dataId])
    );
    if (!before) throw new Error("Task not found");
  }
  const freq = patch.repeat_freq === undefined ? before?.repeat_freq ?? null : patch.repeat_freq;
  const until = !freq ? null : patch.repeat_until === undefined ? before?.repeat_until ?? null : patch.repeat_until;
  if (before && freq) await assertRepeat(dataId, { due_at: patch.due_at === undefined ? before.due_at : patch.due_at, repeat_freq: freq, repeat_until: touchesRepeat ? until : null });

  const sets: string[] = [];
  const params: unknown[] = [id, dataId];
  const set = (col: string, v: unknown) => {
    params.push(v);
    sets.push(`${col} = $${params.length}`);
  };
  if (patch.title !== undefined) set("title", patch.title.trim());
  if (patch.done !== undefined) set("done", patch.done);
  if (patch.due_at !== undefined) {
    set("due_at", patch.due_at);
    // A new deadline gets a fresh overdue notice (markOverdueTasks emits once per overdue_notified_at IS NULL).
    sets.push(`overdue_notified_at = NULL`);
  }
  if (patch.assignee_id !== undefined) set("assignee_id", patch.assignee_id);
  if (patch.priority !== undefined) set("priority", patch.priority);
  if (patch.notes !== undefined) set("notes", patch.notes?.trim() || null);
  if (touchesRepeat) {
    set("repeat_freq", freq);
    set("repeat_until", until);
  }
  if (sets.length === 0) {
    const current = await getTask(dataId, id);
    if (!current) throw new Error("Task not found");
    return current;
  }
  const save = (where = "") =>
    withTaskColumns((ready) => {
      if (!ready && (touchesRepeat || patch.notes !== undefined)) throw new TaskInputError(TASK_UPGRADE_MESSAGE);
      return queryOne<TaskRow>(`UPDATE tasks SET ${sets.join(", ")} WHERE id::text = $1 AND user_id = $2${where} RETURNING ${colsFor(ready)}`, params);
    });
  // Only the request that really moves it from open to done brings up the next one of a repeating task.
  const finished = patch.done === true ? await save(" AND done = FALSE") : null;
  if (finished) await continueRepeat(dataId, id);
  const row = finished ?? (await save());
  if (!row) throw new Error("Task not found");
  if (patch.assignee_id && before && patch.assignee_id !== before.assignee_id && !row.done)
    await notifyAssigned(dataId, { kind: "task", title: row.title, href: taskHref({ id: String(row.id), project_id: before.project_id }), assigneeId: patch.assignee_id, actorId: actorId ?? "api" });
  return toTaskDTO(row);
}

/** Delete a task with its comments, both or neither. */
export async function deleteTask(dataId: string, id: string): Promise<boolean> {
  const comments = await tableExists("task_comments");
  let removed = false;
  await withRetry(() =>
    transaction(async (client) => {
      const r = await client.query(`DELETE FROM tasks WHERE id::text = $1 AND user_id = $2 RETURNING id`, [id, dataId]);
      removed = r.rows.length > 0;
      if (removed && comments) await client.query(`DELETE FROM task_comments WHERE user_id = $1 AND task_id = $2`, [dataId, id]);
    })
  );
  return removed;
}

/** Open tasks past their due date (home tile). */
export async function countOverdueTasks(dataId: string, now: Date = new Date()): Promise<number> {
  const r = await queryOne<{ n: string | number }>(
    `SELECT COUNT(*) AS n FROM tasks WHERE user_id = $1 AND done = FALSE AND due_at IS NOT NULL AND due_at < $2`,
    [dataId, now.toISOString()]
  ).catch(() => null);
  return Number(r?.n ?? 0);
}
