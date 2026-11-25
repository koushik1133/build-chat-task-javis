import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId, readJson } from "@/lib/recruiting/http";
import { deleteGoal, GoalPatchSchema, updateGoal } from "@/lib/people/goals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** PATCH — update / check in (current_value, progress, status). */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ area: null, edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  const body = await readJson(req, GoalPatchSchema);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ goal: await updateGoal(s.scope.dataId, await paramId(ctx), body.data, { userId: s.scope.userId, canManage: s.scope.can("team", true) }) });
  } catch (err) {
    return hrError(err, "people.goal.PATCH");
  }
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ area: null, edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    const ok = await deleteGoal(s.scope.dataId, await paramId(ctx), { userId: s.scope.userId, canManage: s.scope.can("team", true) });
    return ok ? NextResponse.json({ deleted: true }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return hrError(err, "people.goal.DELETE");
  }
}
