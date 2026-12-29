import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { recordAudit } from "@/lib/audit";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { RecruitingError } from "@/lib/recruiting/errors";
import { parseJsonArray } from "@/lib/recruiting/postings";
import { userIdForStaff } from "./access";
import {
  addDaysYmd,
  CHECKLIST_KINDS,
  checklistProgress,
  DEFAULT_OFFBOARDING_TASKS,
  DEFAULT_ONBOARDING_TASKS,
  TASK_ASSIGNEES,
  type ChecklistDTO,
  type ChecklistKind,
  type ChecklistTaskDTO,
  type ChecklistTemplateDTO,
  type TaskAssignee,
  type TemplateTask,
} from "./types";
import { partialOf } from "@/lib/validation/partial";
import { CalendarDate } from "@/lib/validation/calendar-date";

/**
 * Onboarding / offboarding checklists: reusable templates whose tasks carry
 * an assignee role (staff, manager, IT, HR) and a due offset relative to the
 * start date (or last day). Instantiating resolves staff/manager to logins.
 */

const ymd = (v: string | Date | null) => (v === null ? null : typeof v === "string" ? v.slice(0, 10) : v.toISOString().slice(0, 10));
const isoOrNull = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());
const today = () => new Date().toISOString().slice(0, 10);

const TaskSchema = z.object({ title: z.string().trim().min(1).max(200), assignee: z.enum(TASK_ASSIGNEES).default("manager"), due_offset_days: z.number().int().min(-365).max(365).default(0) }).strict();

export const TemplateInputSchema = z
  .object({
    kind: z.enum(CHECKLIST_KINDS).default("onboarding"),
    name: z.string().trim().min(1).max(120),
    tasks: z.array(TaskSchema).min(1).max(60),
    is_default: z.boolean().default(false),
  })
  .strict();
export type TemplateInput = z.infer<typeof TemplateInputSchema>;
export const TemplatePatchSchema = partialOf(TemplateInputSchema).strict();

interface TemplateRow {
  id: string;
  kind: string;
  name: string;
  tasks: string;
  is_default: boolean;
  updated_at: string | Date;
}

function toTemplate(r: TemplateRow): ChecklistTemplateDTO {
  return {
    id: r.id,
    kind: r.kind === "offboarding" ? "offboarding" : "onboarding",
    name: r.name,
    tasks: parseJsonArray<TemplateTask>(r.tasks).filter((t) => t && typeof t.title === "string"),
    is_default: Boolean(r.is_default),
    updated_at: new Date(r.updated_at).toISOString(),
  };
}

export async function listTemplates(dataId: string, kind?: ChecklistKind | null): Promise<ChecklistTemplateDTO[]> {
  const rows = await query<TemplateRow>(
    `SELECT id, kind, name, tasks, is_default, updated_at FROM checklist_templates WHERE user_id = $1 ${kind ? "AND kind = $2" : ""} ORDER BY is_default DESC, name ASC LIMIT 200`,
    kind ? [dataId, kind] : [dataId]
  );
  return rows.map(toTemplate);
}

export async function getTemplate(dataId: string, id: string): Promise<ChecklistTemplateDTO | null> {
  const row = await queryOne<TemplateRow>(`SELECT id, kind, name, tasks, is_default, updated_at FROM checklist_templates WHERE user_id = $1 AND id = $2`, [dataId, id]);
  return row ? toTemplate(row) : null;
}

async function clearDefault(dataId: string, kind: ChecklistKind, exceptId: string): Promise<void> {
  await query(`UPDATE checklist_templates SET is_default = FALSE WHERE user_id = $1 AND kind = $2 AND id <> $3 AND is_default = TRUE`, [dataId, kind, exceptId]);
}

export async function createTemplate(dataId: string, input: TemplateInput, actorId: string | null): Promise<ChecklistTemplateDTO> {
  const id = randomUUID();
  await query(`INSERT INTO checklist_templates (id, user_id, kind, name, tasks, is_default) VALUES ($1, $2, $3, $4, $5, $6)`, [id, dataId, input.kind, input.name, JSON.stringify(input.tasks), input.is_default]);
  if (input.is_default) await clearDefault(dataId, input.kind, id);
  void recordAudit({ dataId, userId: actorId }, { action: "checklist_template.created", entity: "checklist_template", entityId: id, after: { name: input.name, kind: input.kind } });
  return (await getTemplate(dataId, id)) as ChecklistTemplateDTO;
}

export async function updateTemplate(dataId: string, id: string, patch: z.infer<typeof TemplatePatchSchema>, actorId: string | null): Promise<ChecklistTemplateDTO> {
  const t = await getTemplate(dataId, id);
  if (!t) throw new RecruitingError(404, "Checklist template not found");
  const next = { ...t, ...patch };
  await query(`UPDATE checklist_templates SET kind = $3, name = $4, tasks = $5, is_default = $6, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id, next.kind, next.name, JSON.stringify(next.tasks), next.is_default]);
  if (next.is_default) await clearDefault(dataId, next.kind, id);
  void recordAudit({ dataId, userId: actorId }, { action: "checklist_template.updated", entity: "checklist_template", entityId: id });
  return (await getTemplate(dataId, id)) as ChecklistTemplateDTO;
}

export async function deleteTemplate(dataId: string, id: string): Promise<boolean> {
  const rows = await query<{ id: string }>(`DELETE FROM checklist_templates WHERE user_id = $1 AND id = $2 RETURNING id`, [dataId, id]);
  return rows.length > 0;
}

/* ---------- checklists ---------- */

interface ChecklistRow {
  id: string;
  kind: string;
  template_id: string | null;
  staff_id: string;
  staff_name: string | null;
  title: string;
  anchor_date: string | Date;
  status: string;
  completed_at: string | Date | null;
  created_at: string | Date;
}

interface TaskRow {
  id: string;
  checklist_id: string;
  position: number;
  title: string;
  assignee: string;
  assignee_user_id: string | null;
  due_on: string | Date | null;
  done_at: string | Date | null;
  done_by: string | null;
}

const CL_COLS = `c.id, c.kind, c.template_id, c.staff_id, s.display_name AS staff_name, c.title, c.anchor_date::text AS anchor_date, c.status, c.completed_at, c.created_at`;
const CL_FROM = `people_checklists c LEFT JOIN staff_profiles s ON s.id = c.staff_id AND s.user_id = c.user_id`;
const TASK_COLS = `id, checklist_id, position, title, assignee, assignee_user_id, due_on::text AS due_on, done_at, done_by`;

function toTask(r: TaskRow): ChecklistTaskDTO {
  return {
    id: r.id,
    checklist_id: r.checklist_id,
    position: Number(r.position),
    title: r.title,
    assignee: (TASK_ASSIGNEES as readonly string[]).includes(r.assignee) ? (r.assignee as TaskAssignee) : "manager",
    assignee_user_id: r.assignee_user_id,
    due_on: ymd(r.due_on),
    done_at: isoOrNull(r.done_at),
    done_by: r.done_by,
  };
}

function toChecklist(r: ChecklistRow, tasks: ChecklistTaskDTO[], withTasks: boolean): ChecklistDTO {
  return {
    id: r.id,
    kind: r.kind === "offboarding" ? "offboarding" : "onboarding",
    template_id: r.template_id,
    staff_id: r.staff_id,
    staff_name: r.staff_name,
    title: r.title,
    anchor_date: ymd(r.anchor_date) as string,
    status: r.status === "completed" ? "completed" : r.status === "cancelled" ? "cancelled" : "open",
    completed_at: isoOrNull(r.completed_at),
    created_at: new Date(r.created_at).toISOString(),
    progress: checklistProgress(tasks, today()),
    ...(withTasks ? { tasks } : {}),
  };
}

export const ChecklistCreateSchema = z
  .object({
    staff_id: z.string().trim().min(1).max(100),
    kind: z.enum(CHECKLIST_KINDS).default("onboarding"),
    template_id: z.string().trim().max(100).nullable().optional(),
    anchor_date: CalendarDate.optional(),
    title: z.string().trim().max(160).optional(),
  })
  .strict();
export type ChecklistCreate = z.infer<typeof ChecklistCreateSchema>;

/**
 * Instantiate a checklist for a staff member. Template precedence: explicit
 * → the org default for the kind → built-in defaults. Staff/manager tasks are
 * assigned to the matching logins (when linked); IT/HR tasks stay with the
 * team editors. Assignees get an in-app notification.
 */
export async function createChecklist(dataId: string, input: ChecklistCreate & { source_offer_id?: string | null }, actorId: string | null): Promise<ChecklistDTO> {
  const staff = await queryOne<{ id: string; display_name: string; start_date: string | null; end_date: string | null; manager_id: string | null }>(
    `SELECT id, display_name, start_date::text AS start_date, end_date::text AS end_date, manager_id FROM staff_profiles WHERE user_id = $1 AND id = $2`,
    [dataId, input.staff_id]
  );
  if (!staff) throw new RecruitingError(404, "Staff profile not found");
  let template: ChecklistTemplateDTO | null = null;
  if (input.template_id) {
    template = await getTemplate(dataId, input.template_id);
    if (!template) throw new RecruitingError(404, "Checklist template not found");
  } else {
    template = (await listTemplates(dataId, input.kind)).find((t) => t.is_default) ?? null;
  }
  const kind: ChecklistKind = template?.kind ?? input.kind;
  const tasks = template?.tasks.length ? template.tasks : kind === "onboarding" ? DEFAULT_ONBOARDING_TASKS : DEFAULT_OFFBOARDING_TASKS;
  const anchor = input.anchor_date ?? (kind === "onboarding" ? staff.start_date : staff.end_date)?.slice(0, 10) ?? today();
  const [staffUser, managerUser] = await Promise.all([userIdForStaff(dataId, staff.id), staff.manager_id ? userIdForStaff(dataId, staff.manager_id) : Promise.resolve(null)]);
  const id = randomUUID();
  const title = input.title?.trim() || `${kind === "onboarding" ? "Onboarding" : "Offboarding"}: ${staff.display_name}`;
  await query(
    `INSERT INTO people_checklists (id, user_id, kind, template_id, staff_id, title, anchor_date, status, source_offer_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, 'open', $8, $9)`,
    [id, dataId, kind, template?.id ?? null, staff.id, title, anchor, input.source_offer_id ?? null, actorId]
  );
  const assigned = new Set<string>();
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    const who = t.assignee === "staff" ? staffUser : t.assignee === "manager" ? managerUser : null;
    if (who) assigned.add(who);
    await query(`INSERT INTO checklist_tasks (id, user_id, checklist_id, position, title, assignee, assignee_user_id, due_on) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [
      randomUUID(),
      dataId,
      id,
      i,
      t.title,
      t.assignee,
      who,
      addDaysYmd(anchor, t.due_offset_days),
    ]);
  }
  for (const u of assigned) {
    await enqueueNotification(dataId, { channel: "in_app", recipient: u, subject: title, body: `You have ${kind} tasks for ${staff.display_name}.`, data: { kind: "people_checklist", checklist_id: id, href: "/people?tab=onboarding" } }).catch(() => undefined);
  }
  void recordAudit({ dataId, userId: actorId }, { action: "people_checklist.created", entity: "people_checklist", entityId: id, after: { staff_id: staff.id, kind, tasks: tasks.length } });
  return (await getChecklist(dataId, id)) as ChecklistDTO;
}

export async function getChecklist(dataId: string, id: string): Promise<ChecklistDTO | null> {
  const row = await queryOne<ChecklistRow>(`SELECT ${CL_COLS} FROM ${CL_FROM} WHERE c.user_id = $1 AND c.id = $2`, [dataId, id]);
  if (!row) return null;
  const tasks = (await query<TaskRow>(`SELECT ${TASK_COLS} FROM checklist_tasks WHERE user_id = $1 AND checklist_id = $2 ORDER BY position ASC LIMIT 200`, [dataId, id])).map(toTask);
  return toChecklist(row, tasks, true);
}

export async function listChecklists(dataId: string, opts: { status?: string | null; staff_id?: string | null; kind?: ChecklistKind | null; withTasks?: boolean } = {}): Promise<ChecklistDTO[]> {
  const params: unknown[] = [dataId];
  const where = ["c.user_id = $1"];
  if (opts.status) {
    params.push(opts.status);
    where.push(`c.status = $${params.length}`);
  }
  if (opts.staff_id) {
    params.push(opts.staff_id);
    where.push(`c.staff_id = $${params.length}`);
  }
  if (opts.kind) {
    params.push(opts.kind);
    where.push(`c.kind = $${params.length}`);
  }
  const rows = await query<ChecklistRow>(`SELECT ${CL_COLS} FROM ${CL_FROM} WHERE ${where.join(" AND ")} ORDER BY c.created_at DESC LIMIT 200`, params);
  if (!rows.length) return [];
  const tasks = (await query<TaskRow>(`SELECT ${TASK_COLS} FROM checklist_tasks WHERE user_id = $1 AND checklist_id = ANY($2) ORDER BY position ASC LIMIT 5000`, [dataId, rows.map((r) => r.id)])).map(toTask);
  return rows.map((r) => toChecklist(r, tasks.filter((t) => t.checklist_id === r.id), Boolean(opts.withTasks)));
}

/** Open tasks assigned to a user across all checklists (their "my tasks" list). */
export async function listMyTasks(dataId: string, userId: string): Promise<Array<ChecklistTaskDTO & { checklist_title: string }>> {
  const rows = await query<TaskRow & { checklist_title: string }>(
    `SELECT t.id, t.checklist_id, t.position, t.title, t.assignee, t.assignee_user_id, t.due_on::text AS due_on, t.done_at, t.done_by, c.title AS checklist_title
       FROM checklist_tasks t JOIN people_checklists c ON c.id = t.checklist_id AND c.user_id = t.user_id
      WHERE t.user_id = $1 AND t.assignee_user_id = $2 AND t.done_at IS NULL AND c.status = 'open' ORDER BY t.due_on ASC NULLS LAST LIMIT 200`,
    [dataId, userId]
  );
  return rows.map((r) => ({ ...toTask(r), checklist_title: r.checklist_title }));
}

/** Tick / untick a task. Team editors may change any task; others only tasks assigned to them. Completes the checklist when the last task is done. */
export async function setTaskDone(dataId: string, taskId: string, done: boolean, viewer: { userId: string; canManage: boolean }): Promise<ChecklistDTO> {
  const task = await queryOne<TaskRow>(`SELECT ${TASK_COLS} FROM checklist_tasks WHERE user_id = $1 AND id = $2`, [dataId, taskId]);
  if (!task) throw new RecruitingError(404, "Task not found");
  if (!viewer.canManage && task.assignee_user_id !== viewer.userId) throw new RecruitingError(404, "Task not found");
  await query(`UPDATE checklist_tasks SET done_at = ${done ? "COALESCE(done_at, NOW())" : "NULL"}, done_by = $3 WHERE user_id = $1 AND id = $2`, [dataId, taskId, done ? viewer.userId : null]);
  const open = await queryOne<{ n: string | number }>(`SELECT COUNT(*) AS n FROM checklist_tasks WHERE user_id = $1 AND checklist_id = $2 AND done_at IS NULL`, [dataId, task.checklist_id]);
  if (Number(open?.n ?? 0) === 0) await query(`UPDATE people_checklists SET status = 'completed', completed_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'open'`, [dataId, task.checklist_id]);
  else await query(`UPDATE people_checklists SET status = 'open', completed_at = NULL WHERE user_id = $1 AND id = $2 AND status = 'completed'`, [dataId, task.checklist_id]);
  return (await getChecklist(dataId, task.checklist_id)) as ChecklistDTO;
}

export async function cancelChecklist(dataId: string, id: string, actorId: string | null): Promise<boolean> {
  const rows = await query<{ id: string }>(`UPDATE people_checklists SET status = 'cancelled' WHERE user_id = $1 AND id = $2 AND status <> 'cancelled' RETURNING id`, [dataId, id]);
  if (rows.length) void recordAudit({ dataId, userId: actorId }, { action: "people_checklist.cancelled", entity: "people_checklist", entityId: id });
  return rows.length > 0;
}

/** Open checklists with progress + overdue tasks (agent tool + dashboard). */
export async function onboardingStatus(dataId: string): Promise<{ open: ChecklistDTO[]; overdue_tasks: number; completed_last_30d: number }> {
  const open = await listChecklists(dataId, { status: "open" });
  const done = await queryOne<{ n: string | number }>(`SELECT COUNT(*) AS n FROM people_checklists WHERE user_id = $1 AND status = 'completed' AND completed_at >= NOW() - INTERVAL '30 days'`, [dataId]);
  return { open, overdue_tasks: open.reduce((a, c) => a + c.progress.overdue, 0), completed_last_30d: Number(done?.n ?? 0) };
}
