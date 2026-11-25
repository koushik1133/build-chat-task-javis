import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, readJson } from "@/lib/recruiting/http";
import { createGoal, GoalInputSchema, listGoals } from "@/lib/people/goals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/people/goals?staff_id=&cycle_id= — goals and OKRs (key results nested + rolled up). */
export async function GET(req: NextRequest) {
  const s = await hrScope({ area: null, edit: false, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    const sp = req.nextUrl.searchParams;
    return NextResponse.json({ goals: await listGoals(s.scope.dataId, { staff_id: sp.get("staff_id")?.slice(0, 100) || null, cycle_id: sp.get("cycle_id")?.slice(0, 100) || null }) });
  } catch (err) {
    return hrError(err, "people.goals.GET");
  }
}

/** POST — create a goal for yourself or a report (team objectives need a team editor). */
export async function POST(req: NextRequest) {
  const s = await hrScope({ area: null, edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  const body = await readJson(req, GoalInputSchema);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ goal: await createGoal(s.scope.dataId, body.data, { userId: s.scope.userId, canManage: s.scope.can("team", true) }) }, { status: 201 });
  } catch (err) {
    return hrError(err, "people.goals.POST");
  }
}
