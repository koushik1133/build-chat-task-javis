import { NextResponse } from "next/server";
import { hrError, hrScope, isAdminRole } from "@/lib/recruiting/http";
import { listMembers, staffIdForUser } from "@/lib/people/access";
import { listMyTasks } from "@/lib/people/checklists";
import { listInterviewsForInterviewer } from "@/lib/recruiting/interviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/people/me — the caller's staff profile id, permissions, open checklist tasks, interviews they sit on, and the member list (for 1:1 / peer pickers). */
export async function GET() {
  const s = await hrScope({ area: null, edit: false, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    const d = s.scope.dataId;
    const [staffId, tasks, interviews, members] = await Promise.all([staffIdForUser(d, s.scope.userId), listMyTasks(d, s.scope.userId), listInterviewsForInterviewer(d, s.scope.userId, 20), listMembers(d)]);
    return NextResponse.json({
      user_id: s.scope.userId,
      staff_id: staffId,
      role: s.scope.role,
      is_admin: isAdminRole(s.scope.role),
      can_view_team: s.scope.can("team", false),
      can_manage_team: s.scope.can("team", true),
      tasks,
      interviews,
      members: members.map((m) => ({ user_id: m.user_id, name: m.name, staff_id: m.staff_id })),
    });
  } catch (err) {
    return hrError(err, "people.me.GET");
  }
}
