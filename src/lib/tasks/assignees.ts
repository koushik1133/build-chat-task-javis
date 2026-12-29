import type { Scope } from "@/lib/auth/scope";
import { query } from "@/lib/dsql";

/**
 * The people work can be given to: the owner and everyone with an active login. Names only, so staff who may not open
 * the Team page can still pick a colleague. No roles, no invites, and an email address only for those who may see the team.
 */
export interface AssigneeDTO {
  userId: string;
  label: string;
  isSelf: boolean;
}

interface MemberRow {
  id: string;
  user_id: string | null;
  role: string;
  invited_email: string | null;
}

export async function listAssignees(scope: Pick<Scope, "dataId" | "orgId" | "userId" | "email" | "can">): Promise<AssigneeDTO[]> {
  const rows = await query<MemberRow>(
    `SELECT id, user_id, role, invited_email FROM memberships
      WHERE org_id = $1 AND status = 'active' AND user_id IS NOT NULL
      ORDER BY (role = 'owner') DESC, created_at ASC, id ASC`,
    [scope.orgId]
  );
  // A name is a nicety: without the staff list, people are shown by the first part of their address.
  const staff = await query<{ membership_id: string; display_name: string | null }>(
    `SELECT membership_id, display_name FROM staff_profiles WHERE user_id = $1 AND membership_id IS NOT NULL`,
    [scope.dataId]
  ).catch(() => []);
  const names = new Map(staff.map((s) => [s.membership_id, s.display_name?.trim() || null] as const));
  const fullEmail = scope.can("team", false);

  const people = new Map<string, AssigneeDTO>();
  const add = (userId: string, name: string | null | undefined, address: string | null, fallback: string) => {
    if (people.has(userId)) return;
    const email = address ?? (userId === scope.userId ? scope.email : null);
    people.set(userId, { userId, label: name || (fullEmail ? email : email?.split("@")[0]) || fallback, isSelf: userId === scope.userId });
  };
  // The owner may have no membership row. A client workspace's data id is the workspace itself, not a person.
  if (scope.dataId !== scope.orgId && !rows.some((r) => r.user_id === scope.dataId)) add(scope.dataId, null, null, "Workspace owner");
  for (const r of rows) if (r.user_id) add(r.user_id, names.get(r.id), r.invited_email, r.role === "owner" ? "Workspace owner" : "Teammate");

  // Two people called Sam must be told apart.
  const seen = new Map<string, number>();
  return [...people.values()].map((p) => {
    const key = p.label.toLowerCase();
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n === 1 ? p : { ...p, label: `${p.label} (${n})` };
  });
}
