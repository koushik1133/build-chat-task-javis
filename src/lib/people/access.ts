import { query, queryOne } from "@/lib/dsql";

/**
 * Who is who: org members (auth users) ↔ staff profiles. A staff profile is
 * linked to a login through `staff_profiles.membership_id`. People-ops
 * visibility rules (reviews, 1:1 notes, employee documents) are decided on
 * these ids, never on display names.
 */

export interface Viewer {
  userId: string;
  role: string;
}

export function isAdmin(viewer: Pick<Viewer, "role">): boolean {
  return viewer.role === "owner" || viewer.role === "admin";
}

export interface MemberRef {
  user_id: string;
  role: string;
  email: string | null;
  staff_id: string | null;
  name: string;
}

/** Active members of the org owned by `dataId`, with their staff profile when linked. The owner is always included. */
export async function listMembers(dataId: string): Promise<MemberRef[]> {
  const rows = await query<{ user_id: string; role: string; email: string | null; staff_id: string | null; display_name: string | null }>(
    `SELECT m.user_id, m.role, m.invited_email AS email, s.id AS staff_id, s.display_name
       FROM memberships m
       JOIN organizations o ON o.id = m.org_id
       LEFT JOIN staff_profiles s ON s.membership_id = m.id AND s.user_id = o.owner_user_id
      WHERE o.owner_user_id = $1 AND m.status = 'active' AND m.user_id IS NOT NULL
      ORDER BY m.created_at ASC LIMIT 1000`,
    [dataId]
  ).catch(() => []);
  const seen = new Set<string>();
  const out: MemberRef[] = [];
  for (const r of rows) {
    if (seen.has(r.user_id)) continue;
    seen.add(r.user_id);
    out.push({ user_id: r.user_id, role: r.role, email: r.email, staff_id: r.staff_id, name: r.display_name ?? r.email ?? (r.role === "owner" ? "Workspace owner" : "Team member") });
  }
  if (!seen.has(dataId)) out.unshift({ user_id: dataId, role: "owner", email: null, staff_id: null, name: "Workspace owner" });
  return out;
}

export async function memberNameMap(dataId: string): Promise<Map<string, string>> {
  return new Map((await listMembers(dataId)).map((m) => [m.user_id, m.name]));
}

/** Staff profile id linked to this auth user, or null. */
export async function staffIdForUser(dataId: string, userId: string): Promise<string | null> {
  const row = await queryOne<{ id: string }>(
    `SELECT s.id FROM staff_profiles s JOIN memberships m ON m.id = s.membership_id JOIN organizations o ON o.id = m.org_id
      WHERE s.user_id = $1 AND o.owner_user_id = $1 AND m.user_id = $2 AND m.status = 'active' LIMIT 1`,
    [dataId, userId]
  ).catch(() => null);
  return row?.id ?? null;
}

/** Auth user behind a staff profile, or null (field crew without a login). */
export async function userIdForStaff(dataId: string, staffId: string): Promise<string | null> {
  const row = await queryOne<{ user_id: string | null }>(
    `SELECT m.user_id FROM staff_profiles s JOIN memberships m ON m.id = s.membership_id JOIN organizations o ON o.id = m.org_id
      WHERE s.user_id = $1 AND o.owner_user_id = $1 AND s.id = $2 AND m.status = 'active' LIMIT 1`,
    [dataId, staffId]
  ).catch(() => null);
  return row?.user_id ?? null;
}

/** Map staff id → auth user id for every linked profile. */
export async function staffUserMap(dataId: string): Promise<Map<string, string>> {
  const rows = await query<{ staff_id: string; user_id: string }>(
    `SELECT s.id AS staff_id, m.user_id FROM staff_profiles s JOIN memberships m ON m.id = s.membership_id JOIN organizations o ON o.id = m.org_id
      WHERE s.user_id = $1 AND o.owner_user_id = $1 AND m.status = 'active' AND m.user_id IS NOT NULL LIMIT 2000`,
    [dataId]
  ).catch(() => []);
  return new Map(rows.map((r) => [r.staff_id, r.user_id]));
}

export async function isActiveMember(dataId: string, userId: string): Promise<boolean> {
  if (userId === dataId) return true;
  const row = await queryOne<{ ok: number }>(
    `SELECT 1 AS ok FROM memberships m JOIN organizations o ON o.id = m.org_id WHERE o.owner_user_id = $1 AND m.user_id = $2 AND m.status = 'active' LIMIT 1`,
    [dataId, userId]
  ).catch(() => null);
  return Boolean(row);
}
