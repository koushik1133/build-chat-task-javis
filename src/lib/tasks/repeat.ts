import { createHash } from "crypto";
import { isWorkspaceMember } from "@/lib/auth/members";
import { zonedParts, zonedToUtc } from "@/lib/calendar/slots";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { withTaskColumns } from "./columns";
import { isTaskRepeat, type TaskRepeat } from "./repeat.shared";

/**
 * Repeating tasks. Finishing one creates the next, due at the same local time on the next date. "Done" is written in
 * several places (task list, projects, crew links, the assistant); each calls `continueRepeat` after a real change from
 * open to done.
 */

const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, "0");
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** YYYY-MM-DD of an instant on the workspace's calendar. */
export function localDay(at: Date, timezone: string): string {
  const p = zonedParts(at, timezone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** The same local time `days` calendar days later (or earlier), across clock changes. */
export function shiftDays(at: Date, days: number, timezone: string): Date {
  const p = zonedParts(at, timezone);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return new Date(zonedToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), p.hour * 60 + p.minute, timezone).getTime() + p.second * 1000);
}

export interface NextDue {
  due: Date;
  /** The day of the month a monthly task is meant for, so the 31st comes back after a short month. */
  day: number | null;
}

/**
 * Pure: when the next one is due, or null when the series has ended. A task finished late moves on to the next date still
 * ahead instead of leaving a trail of overdue copies.
 */
export function nextDue(input: { due: Date; freq: TaskRepeat; until?: string | null; day?: number | null; timezone: string; now: Date }): NextDue | null {
  const { due, freq, until, timezone, now } = input;
  const p = zonedParts(due, timezone);
  // The stored day counts only while the due date still follows from it; a date somebody moved starts afresh.
  const day = input.day && Math.min(input.day, daysInMonth(p.year, p.month)) === p.day ? input.day : p.day;
  const at = (k: number): Date => {
    if (freq !== "monthly") return shiftDays(due, k * (freq === "weekly" ? 7 : 1), timezone);
    const first = new Date(Date.UTC(p.year, p.month - 1 + k, 1));
    const y = first.getUTCFullYear();
    const m = first.getUTCMonth() + 1;
    return new Date(zonedToUtc(y, m, Math.min(day, daysInMonth(y, m)), p.hour * 60 + p.minute, timezone).getTime() + p.second * 1000);
  };
  // Start just before the first date that can be ahead, so years of lateness do not mean years of steps.
  const late = Math.max(0, now.getTime() - due.getTime()) / DAY_MS;
  let k = Math.max(1, Math.floor(late / (freq === "daily" ? 1 : freq === "weekly" ? 7 : 31)) - 1);
  let next = at(k);
  while (next.getTime() <= now.getTime() || next.getTime() <= due.getTime()) next = at(++k);
  if (until && localDay(next, timezone) > until) return null;
  return { due: next, day: freq === "monthly" ? day : null };
}

/** Pure: what is wrong with a repeat setting, in plain words, or null. */
export function repeatProblem(t: { due_at: string | Date | null; repeat_freq: string | null; repeat_until: string | null }, timezone: string): string | null {
  if (!t.repeat_freq) return null;
  if (!t.due_at) return "A repeating task needs a due date.";
  if (t.repeat_until && t.repeat_until < localDay(new Date(t.due_at), timezone)) return "The repeat cannot end before the due date.";
  return null;
}

/**
 * The next task's id is made from the one that was finished, so a double click, a retry or finishing the same task twice
 * can only ever make one.
 */
export function repeatTaskId(dataId: string, taskId: string): string {
  const h = createHash("sha256").update(`task-repeat:${dataId}:${taskId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** The workspace's time zone. Loaded on use: the calendar module is large and most task work never needs it. */
export async function workspaceTimezone(dataId: string): Promise<string> {
  const { orgTimezone } = await import("@/lib/calendar/booking");
  return orgTimezone(dataId);
}

interface RepeatRow {
  id: string;
  title: string;
  due_at: string | Date | null;
  assignee_id: string | null;
  priority: string | null;
  project_id: string | null;
  milestone_id: string | null;
  estimate_minutes: number | string | null;
  sort: number | string | null;
  notes: string | null;
  repeat_freq: string | null;
  repeat_until: string | null;
  repeat_day: number | string | null;
}

async function createNext(dataId: string, taskId: string, now: Date): Promise<{ id: string; due_at: string } | null> {
  const row = await withTaskColumns(async (ready) =>
    ready
      ? queryOne<RepeatRow>(
          `SELECT id::text AS id, title, due_at, assignee_id, priority, project_id, milestone_id, estimate_minutes, sort, notes, repeat_freq, repeat_until::text AS repeat_until, repeat_day
             FROM tasks WHERE id::text = $1 AND user_id = $2 AND repeat_freq IS NOT NULL AND deleted_at IS NULL`,
          [taskId, dataId]
        )
      : null
  );
  if (!row || !row.due_at || !isTaskRepeat(row.repeat_freq)) return null;
  // An archived project is finished: its routine jobs stop with it.
  if (row.project_id) {
    const project = await queryOne<{ archived_at: string | Date | null }>(`SELECT archived_at FROM projects WHERE id = $1 AND user_id = $2`, [row.project_id, dataId]);
    if (project?.archived_at) return null;
  }
  const next = nextDue({ due: new Date(row.due_at), freq: row.repeat_freq, until: row.repeat_until, day: Number(row.repeat_day) || null, timezone: await workspaceTimezone(dataId), now });
  if (!next) return null;
  // Somebody who has left cannot be given new work.
  const assignee = row.assignee_id && (await isWorkspaceMember(dataId, row.assignee_id)) ? row.assignee_id : null;
  const id = repeatTaskId(dataId, row.id);
  const due = next.due.toISOString();
  // depends_on is left out: the tasks it waited for belong to the round that has just finished.
  const made = await withRetry(() =>
    query<{ id: string }>(
      `INSERT INTO tasks (id, user_id, title, due_at, assignee_id, priority, project_id, milestone_id, estimate_minutes, sort, notes, repeat_freq, repeat_until, repeat_day, repeat_parent_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       ON CONFLICT DO NOTHING RETURNING id::text AS id`,
      [id, dataId, row.title, due, assignee, row.priority, row.project_id, row.milestone_id, row.estimate_minutes, row.sort, row.notes, row.repeat_freq, row.repeat_until, next.day, row.id]
    )
  );
  if (!made[0]) return null;
  void emitEvent(dataId, { type: "task.created", entity: "task", entityId: id, data: { title: row.title, source: "repeat", due_at: due, assignee_id: assignee, priority: row.priority ?? "normal", project_id: row.project_id } });
  return { id, due_at: due };
}

/**
 * Create the next task after `taskId` went from open to done. Does nothing for an ordinary task. If the next one cannot
 * be saved, the finished task is opened again and the error passed on, so trying again picks the series up.
 */
export async function continueRepeat(dataId: string, taskId: string, now: Date = new Date()): Promise<{ id: string; due_at: string } | null> {
  try {
    return await createNext(dataId, taskId, now);
  } catch (err) {
    await query(`UPDATE tasks SET done = FALSE WHERE id::text = $1 AND user_id = $2`, [taskId, dataId]).catch(() => undefined);
    throw err;
  }
}

export interface DoneRow {
  id: string;
  title: string;
  done: boolean;
  created_at: string | Date;
}

/**
 * Tick or untick a task by id, for the places that change nothing else. Null when there is no such task. `only` narrows
 * which tasks count: extra SQL whose values are numbered from $4.
 */
export async function setTaskDone(
  dataId: string,
  id: string,
  done: boolean,
  only: { and: string; value: unknown[] } = { and: "", value: [] }
): Promise<{ task: DoneRow; next: { id: string; due_at: string } | null } | null> {
  const save = (where: string) =>
    queryOne<DoneRow>(`UPDATE tasks SET done = $3 WHERE id::text = $1 AND user_id = $2 AND deleted_at IS NULL${only.and}${where} RETURNING id::text AS id, title, done, created_at`, [id, dataId, done, ...only.value]);
  // Only the request that really moves it from open to done brings up the next one.
  const finished = done ? await save(" AND done = FALSE") : null;
  if (finished) return { task: finished, next: await continueRepeat(dataId, id) };
  const task = await save("");
  return task ? { task, next: null } : null;
}
