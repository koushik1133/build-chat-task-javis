import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { RecruitingError } from "@/lib/recruiting/errors";
import { parseJsonArray } from "@/lib/recruiting/postings";
import { isActiveMember, isAdmin, memberNameMap, staffIdForUser, type Viewer } from "./access";
import { canViewOneOnOne, type OneOnOneDTO } from "./types";
import { CalendarDate } from "@/lib/validation/calendar-date";

/**
 * 1:1 notes, private to the two participants (owners/admins can read for
 * compliance). Every read filters in SQL *and* re-checks with the pure rule;
 * a note the viewer may not see is a 404, never a 403.
 */

interface Row {
  id: string;
  manager_user_id: string;
  report_user_id: string;
  staff_id: string | null;
  held_on: string;
  title: string | null;
  agenda: string | null;
  notes: string | null;
  action_items: string;
  updated_at: string | Date;
}

const COLS = `id, manager_user_id, report_user_id, staff_id, held_on::text AS held_on, title, agenda, notes, action_items, updated_at`;

function toDto(r: Row, names: Map<string, string>): OneOnOneDTO {
  return {
    id: r.id,
    manager_user_id: r.manager_user_id,
    manager_name: names.get(r.manager_user_id) ?? null,
    report_user_id: r.report_user_id,
    report_name: names.get(r.report_user_id) ?? null,
    staff_id: r.staff_id,
    held_on: r.held_on.slice(0, 10),
    title: r.title,
    agenda: r.agenda,
    notes: r.notes,
    action_items: parseJsonArray<{ text: string; done: boolean }>(r.action_items)
      .filter((a) => a && typeof a.text === "string")
      .map((a) => ({ text: a.text, done: Boolean(a.done) })),
    updated_at: new Date(r.updated_at).toISOString(),
  };
}

const ActionItems = z.array(z.object({ text: z.string().trim().min(1).max(300), done: z.boolean().default(false) }).strict()).max(30);

export const OneOnOneInputSchema = z
  .object({
    /** The other participant. The caller is the manager unless `as_report` is set. */
    with_user_id: z.string().trim().min(1).max(100),
    as_report: z.boolean().default(false),
    held_on: CalendarDate,
    title: z.string().trim().max(160).nullable().optional(),
    agenda: z.string().trim().max(8000).nullable().optional(),
    notes: z.string().trim().max(20_000).nullable().optional(),
    action_items: ActionItems.default([]),
  })
  .strict();
export type OneOnOneInput = z.infer<typeof OneOnOneInputSchema>;
export const OneOnOnePatchSchema = z
  .object({
    held_on: CalendarDate.optional(),
    title: z.string().trim().max(160).nullable().optional(),
    agenda: z.string().trim().max(8000).nullable().optional(),
    notes: z.string().trim().max(20_000).nullable().optional(),
    action_items: ActionItems.optional(),
  })
  .strict();
export type OneOnOnePatch = z.infer<typeof OneOnOnePatchSchema>;

export async function listOneOnOnes(dataId: string, viewer: Viewer, opts: { with_user_id?: string | null; all?: boolean } = {}): Promise<OneOnOneDTO[]> {
  const params: unknown[] = [dataId];
  const where = ["user_id = $1"];
  // Admins see everything only when they explicitly ask for it (compliance view); otherwise their own.
  if (!(opts.all && isAdmin(viewer))) {
    params.push(viewer.userId);
    where.push(`(manager_user_id = $${params.length} OR report_user_id = $${params.length})`);
  }
  if (opts.with_user_id) {
    params.push(opts.with_user_id);
    where.push(`(manager_user_id = $${params.length} OR report_user_id = $${params.length})`);
  }
  const [rows, names] = await Promise.all([query<Row>(`SELECT ${COLS} FROM one_on_ones WHERE ${where.join(" AND ")} ORDER BY held_on DESC, created_at DESC LIMIT 300`, params), memberNameMap(dataId)]);
  const admin = isAdmin(viewer);
  return rows.filter((r) => canViewOneOnOne(r, { userId: viewer.userId, isAdmin: admin })).map((r) => toDto(r, names));
}

export async function getOneOnOne(dataId: string, id: string, viewer: Viewer): Promise<OneOnOneDTO> {
  const row = await queryOne<Row>(`SELECT ${COLS} FROM one_on_ones WHERE user_id = $1 AND id = $2`, [dataId, id]);
  if (!row || !canViewOneOnOne(row, { userId: viewer.userId, isAdmin: isAdmin(viewer) })) throw new RecruitingError(404, "1:1 not found");
  return toDto(row, await memberNameMap(dataId));
}

export async function createOneOnOne(dataId: string, viewer: Viewer, input: OneOnOneInput): Promise<OneOnOneDTO> {
  if (input.with_user_id === viewer.userId) throw new RecruitingError(400, "A 1:1 needs two different people");
  if (!(await isActiveMember(dataId, input.with_user_id))) throw new RecruitingError(404, "That person is not a member of this workspace");
  const manager = input.as_report ? input.with_user_id : viewer.userId;
  const report = input.as_report ? viewer.userId : input.with_user_id;
  const id = randomUUID();
  await query(
    `INSERT INTO one_on_ones (id, user_id, manager_user_id, report_user_id, staff_id, held_on, title, agenda, notes, action_items, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [id, dataId, manager, report, await staffIdForUser(dataId, report), input.held_on, input.title ?? null, input.agenda ?? null, input.notes ?? null, JSON.stringify(input.action_items), viewer.userId]
  );
  return getOneOnOne(dataId, id, viewer);
}

/** Only the two participants may edit (admins can read, not rewrite, someone else's notes). */
export async function updateOneOnOne(dataId: string, id: string, viewer: Viewer, patch: OneOnOnePatch): Promise<OneOnOneDTO> {
  const row = await queryOne<Row>(`SELECT ${COLS} FROM one_on_ones WHERE user_id = $1 AND id = $2`, [dataId, id]);
  if (!row || !canViewOneOnOne(row, { userId: viewer.userId, isAdmin: isAdmin(viewer) })) throw new RecruitingError(404, "1:1 not found");
  if (row.manager_user_id !== viewer.userId && row.report_user_id !== viewer.userId) throw new RecruitingError(403, "Only the participants can edit a 1:1");
  await query(
    `UPDATE one_on_ones SET held_on = $3, title = $4, agenda = $5, notes = $6, action_items = $7, updated_at = NOW() WHERE user_id = $1 AND id = $2`,
    [
      dataId,
      id,
      patch.held_on ?? row.held_on,
      patch.title === undefined ? row.title : patch.title,
      patch.agenda === undefined ? row.agenda : patch.agenda,
      patch.notes === undefined ? row.notes : patch.notes,
      patch.action_items ? JSON.stringify(patch.action_items) : row.action_items,
    ]
  );
  return getOneOnOne(dataId, id, viewer);
}

export async function deleteOneOnOne(dataId: string, id: string, viewer: Viewer): Promise<boolean> {
  const row = await queryOne<Row>(`SELECT ${COLS} FROM one_on_ones WHERE user_id = $1 AND id = $2`, [dataId, id]);
  if (!row || (row.manager_user_id !== viewer.userId && row.report_user_id !== viewer.userId)) throw new RecruitingError(404, "1:1 not found");
  await query(`DELETE FROM one_on_ones WHERE user_id = $1 AND id = $2`, [dataId, id]);
  return true;
}
