import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { recordAudit } from "@/lib/audit";
import { RecruitingError } from "@/lib/recruiting/errors";
import { buildOrgTree, wouldCreateCycle, type DirectoryEntry, type OrgNode } from "./types";

/**
 * Employee directory + org chart from `staff_profiles.manager_id` (another
 * staff profile id). Directory rows carry work contact details only — never
 * pay rates, PINs or documents — so every member of the org may read them.
 */

interface Row {
  id: string;
  display_name: string;
  email: string | null;
  phone: string | null;
  role_title: string | null;
  department: string | null;
  location: string | null;
  manager_id: string | null;
  start_date: string | null;
  active: boolean;
  has_login: boolean;
}

const COLS = `s.id, s.display_name, s.email, s.phone, s.role_title, s.department, s.location, s.manager_id, s.start_date::text AS start_date, s.active,
  EXISTS (SELECT 1 FROM memberships m WHERE m.id = s.membership_id AND m.status = 'active') AS has_login`;

function toEntry(r: Row): DirectoryEntry {
  return { ...r, start_date: r.start_date ? r.start_date.slice(0, 10) : null, active: Boolean(r.active), has_login: Boolean(r.has_login) };
}

export async function listDirectory(dataId: string, opts: { includeInactive?: boolean; department?: string | null } = {}): Promise<DirectoryEntry[]> {
  const params: unknown[] = [dataId];
  const where = ["s.user_id = $1"];
  if (!opts.includeInactive) where.push("s.active = TRUE");
  if (opts.department) {
    params.push(opts.department);
    where.push(`s.department = $${params.length}`);
  }
  const rows = await query<Row>(`SELECT ${COLS} FROM staff_profiles s WHERE ${where.join(" AND ")} ORDER BY s.display_name ASC LIMIT 2000`, params);
  return rows.map(toEntry);
}

export async function orgChart(dataId: string): Promise<{ roots: OrgNode[]; departments: string[]; count: number }> {
  const people = await listDirectory(dataId);
  const departments = [...new Set(people.map((p) => p.department).filter((d): d is string => Boolean(d)))].sort();
  return { roots: buildOrgTree(people), departments, count: people.length };
}

export const PlacementSchema = z
  .object({
    manager_id: z.string().trim().max(100).nullable().optional(),
    department: z.string().trim().max(80).nullable().optional(),
  })
  .strict();
export type Placement = z.infer<typeof PlacementSchema>;

/** Set a person's manager and/or department. Refuses self-management and reporting loops. */
export async function setPlacement(dataId: string, staffId: string, input: Placement, actorId: string | null): Promise<DirectoryEntry> {
  const all = await listDirectory(dataId, { includeInactive: true });
  const me = all.find((p) => p.id === staffId);
  if (!me) throw new RecruitingError(404, "Staff profile not found");
  const managerId = input.manager_id === undefined ? me.manager_id : input.manager_id;
  if (managerId) {
    if (!all.some((p) => p.id === managerId)) throw new RecruitingError(404, "Manager not found");
    const managerOf = new Map(all.map((p) => [p.id, p.manager_id]));
    if (wouldCreateCycle(managerOf, staffId, managerId)) throw new RecruitingError(400, "That would create a reporting loop");
  }
  const department = input.department === undefined ? me.department : input.department;
  await query(`UPDATE staff_profiles SET manager_id = $3, department = $4, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, staffId, managerId ?? null, department ?? null]);
  void recordAudit({ dataId, userId: actorId }, { action: "staff.placement_changed", entity: "staff_profile", entityId: staffId, before: { manager_id: me.manager_id, department: me.department }, after: { manager_id: managerId ?? null, department: department ?? null } });
  const row = await queryOne<Row>(`SELECT ${COLS} FROM staff_profiles s WHERE s.user_id = $1 AND s.id = $2`, [dataId, staffId]);
  return toEntry(row as Row);
}

/** Direct reports of a staff profile (ids). */
export async function directReports(dataId: string, managerStaffId: string): Promise<string[]> {
  const rows = await query<{ id: string }>(`SELECT id FROM staff_profiles WHERE user_id = $1 AND manager_id = $2 AND active = TRUE LIMIT 500`, [dataId, managerStaffId]);
  return rows.map((r) => r.id);
}
