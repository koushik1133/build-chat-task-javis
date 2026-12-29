import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { listAssignees } from "@/lib/tasks/assignees";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/team/assignees — who a task or ticket can be given to (id and name only), for anyone who can see either. */
export async function GET() {
  let scope;
  try {
    scope = await requireScope();
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!scope.can("tasks", false) && !scope.can("helpdesk", false)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  try {
    return NextResponse.json({ assignees: await listAssignees(scope) });
  } catch (err) {
    console.error("[team] assignees failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Could not load the team" }, { status: 500 });
  }
}
