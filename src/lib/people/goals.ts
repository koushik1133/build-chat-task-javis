import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { RecruitingError } from "@/lib/recruiting/errors";
import { staffIdForUser } from "./access";
import { GOAL_KINDS, GOAL_STATUSES, goalProgress, rollupProgress, type GoalDTO, type GoalKind, type GoalStatus } from "./types";
import { partialOf } from "@/lib/validation/partial";
import { CalendarDate } from "@/lib/validation/calendar-date";

/**
 * Goals and OKRs. Readable by every member of the org (alignment is the
 * point); written by the person the goal belongs to, their manager, or a team
 * editor. Company/team objectives (no staff_id) need a team editor.
 */

interface Row {
  id: string;
  staff_id: string | null;
  staff_name: string | null;
  owner_user_id: string | null;
  parent_id: string | null;
  cycle_id: string | null;
  kind: string;
  title: string;
  description: string | null;
  start_value: number | null;
  target_value: number | null;
  current_value: number | null;
  unit: string | null;
  progress: number;
  status: string;
  due_on: string | null;
  updated_at: string | Date;
}

const COLS = `g.id, g.staff_id, s.display_name AS staff_name, g.owner_user_id, g.parent_id, g.cycle_id, g.kind, g.title, g.description, g.start_value, g.target_value, g.current_value, g.unit, g.progress, g.status, g.due_on::text AS due_on, g.updated_at`;
const FROM = `people_goals g LEFT JOIN staff_profiles s ON s.id = g.staff_id AND s.user_id = g.user_id`;
const n = (v: number | string | null) => (v === null || v === undefined ? null : Number(v));

function toDto(r: Row): GoalDTO {
  const base = {
    id: r.id,
    staff_id: r.staff_id,
    staff_name: r.staff_name,
    owner_user_id: r.owner_user_id,
    parent_id: r.parent_id,
    cycle_id: r.cycle_id,
    kind: (GOAL_KINDS as readonly string[]).includes(r.kind) ? (r.kind as GoalKind) : "goal",
    title: r.title,
    description: r.description,
    start_value: n(r.start_value),
    target_value: n(r.target_value),
    current_value: n(r.current_value),
    unit: r.unit,
    progress: Number(r.progress) || 0,
    status: (GOAL_STATUSES as readonly string[]).includes(r.status) ? (r.status as GoalStatus) : "on_track",
    due_on: r.due_on?.slice(0, 10) ?? null,
    updated_at: new Date(r.updated_at).toISOString(),
  };
  return { ...base, progress: goalProgress(base) };
}

export const GoalInputSchema = z
  .object({
    staff_id: z.string().trim().max(100).nullable().optional(),
    parent_id: z.string().trim().max(100).nullable().optional(),
    cycle_id: z.string().trim().max(100).nullable().optional(),
    kind: z.enum(GOAL_KINDS).default("goal"),
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(4000).nullable().optional(),
    start_value: z.number().finite().nullable().optional(),
    target_value: z.number().finite().nullable().optional(),
    current_value: z.number().finite().nullable().optional(),
    unit: z.string().trim().max(20).nullable().optional(),
    progress: z.number().int().min(0).max(100).default(0),
    status: z.enum(GOAL_STATUSES).default("on_track"),
    due_on: CalendarDate.nullable().optional(),
  })
  .strict();
export type GoalInput = z.infer<typeof GoalInputSchema>;
export const GoalPatchSchema = partialOf(GoalInputSchema.omit({ staff_id: true, parent_id: true, kind: true })).strict();
export type GoalPatch = z.infer<typeof GoalPatchSchema>;

export interface GoalActor {
  userId: string;
  canManage: boolean;
}

/** May the actor write goals for this staff profile? (self, their manager, or a team editor). */
async function canWriteFor(dataId: string, staffId: string | null, actor: GoalActor): Promise<boolean> {
  if (actor.canManage) return true;
  if (!staffId) return false;
  const mine = await staffIdForUser(dataId, actor.userId);
  if (!mine) return false;
  if (mine === staffId) return true;
  const row = await queryOne<{ manager_id: string | null }>(`SELECT manager_id FROM staff_profiles WHERE user_id = $1 AND id = $2`, [dataId, staffId]);
  return row?.manager_id === mine;
}

export async function getGoal(dataId: string, id: string): Promise<GoalDTO | null> {
  const row = await queryOne<Row>(`SELECT ${COLS} FROM ${FROM} WHERE g.user_id = $1 AND g.id = $2`, [dataId, id]);
  return row ? toDto(row) : null;
}

/** Objectives/goals with their key results nested and rolled up. */
export async function listGoals(dataId: string, opts: { staff_id?: string | null; cycle_id?: string | null } = {}): Promise<GoalDTO[]> {
  const params: unknown[] = [dataId];
  const where = ["g.user_id = $1"];
  if (opts.staff_id) {
    params.push(opts.staff_id);
    where.push(`g.staff_id = $${params.length}`);
  }
  if (opts.cycle_id) {
    params.push(opts.cycle_id);
    where.push(`g.cycle_id = $${params.length}`);
  }
  const rows = (await query<Row>(`SELECT ${COLS} FROM ${FROM} WHERE ${where.join(" AND ")} ORDER BY g.created_at ASC LIMIT 2000`, params)).map(toDto);
  const top = rows.filter((g) => !g.parent_id || !rows.some((p) => p.id === g.parent_id));
  return top.map((g) => {
    const krs = rows.filter((k) => k.parent_id === g.id);
    return krs.length ? { ...g, key_results: krs, progress: rollupProgress(krs, g.progress) } : g;
  });
}

export async function createGoal(dataId: string, input: GoalInput, actor: GoalActor): Promise<GoalDTO> {
  let staffId = input.staff_id ?? null;
  if (input.parent_id) {
    const parent = await getGoal(dataId, input.parent_id);
    if (!parent) throw new RecruitingError(404, "Parent objective not found");
    if (parent.parent_id) throw new RecruitingError(400, "Key results cannot have their own key results");
    staffId = staffId ?? parent.staff_id;
  }
  if (staffId) {
    const s = await queryOne<{ id: string }>(`SELECT id FROM staff_profiles WHERE user_id = $1 AND id = $2`, [dataId, staffId]);
    if (!s) throw new RecruitingError(404, "Staff profile not found");
  }
  if (!(await canWriteFor(dataId, staffId, actor))) throw new RecruitingError(403, staffId ? "You can only set goals for yourself or your reports" : "Only team editors can set team objectives");
  const id = randomUUID();
  await query(
    `INSERT INTO people_goals (id, user_id, staff_id, owner_user_id, parent_id, cycle_id, kind, title, description, start_value, target_value, current_value, unit, progress, status, due_on, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
    [
      id,
      dataId,
      staffId,
      actor.userId,
      input.parent_id ?? null,
      input.cycle_id ?? null,
      input.parent_id ? "key_result" : input.kind,
      input.title,
      input.description ?? null,
      input.start_value ?? null,
      input.target_value ?? null,
      input.current_value ?? input.start_value ?? null,
      input.unit ?? null,
      input.progress,
      input.status,
      input.due_on ?? null,
      actor.userId,
    ]
  );
  return (await getGoal(dataId, id)) as GoalDTO;
}

export async function updateGoal(dataId: string, id: string, patch: GoalPatch, actor: GoalActor): Promise<GoalDTO> {
  const g = await getGoal(dataId, id);
  if (!g) throw new RecruitingError(404, "Goal not found");
  if (!(await canWriteFor(dataId, g.staff_id, actor))) throw new RecruitingError(403, "You cannot edit this goal");
  const next = { ...g, ...patch };
  await query(
    `UPDATE people_goals SET cycle_id = $3, title = $4, description = $5, start_value = $6, target_value = $7, current_value = $8, unit = $9, progress = $10, status = $11, due_on = $12, updated_at = NOW()
      WHERE user_id = $1 AND id = $2`,
    [dataId, id, next.cycle_id ?? null, next.title, next.description ?? null, next.start_value ?? null, next.target_value ?? null, next.current_value ?? null, next.unit ?? null, Math.round(next.progress), next.status, next.due_on ?? null]
  );
  return (await getGoal(dataId, id)) as GoalDTO;
}

export async function deleteGoal(dataId: string, id: string, actor: GoalActor): Promise<boolean> {
  const g = await getGoal(dataId, id);
  if (!g) return false;
  if (!(await canWriteFor(dataId, g.staff_id, actor))) throw new RecruitingError(403, "You cannot delete this goal");
  await query(`DELETE FROM people_goals WHERE user_id = $1 AND (id = $2 OR parent_id = $2)`, [dataId, id]);
  return true;
}
