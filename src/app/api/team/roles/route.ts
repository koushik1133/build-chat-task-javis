import { NextResponse } from "next/server";
import { z } from "zod";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { ADJUSTABLE_ROLES, adjustableAreas } from "@/lib/auth/roles";
import { loadRoleMatrix, resetRole, RolePermissionError, setRoleAreaLevel } from "@/lib/auth/role-permissions";
import { recordAudit } from "@/lib/audit";
import { rateLimitAsync } from "@/lib/request-limits";

export const dynamic = "force-dynamic";

/** GET /api/team/roles — what each role below admin can do in this workspace. Anyone who can see the team may read it. */
export async function GET() {
  let scope;
  try {
    scope = await requireScope({ area: "team" });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const matrix = await loadRoleMatrix(scope.orgId);
  return NextResponse.json(
    { ...matrix, roles: ADJUSTABLE_ROLES, areas: adjustableAreas(), canAdjust: scope.isOwner },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}

const Body = z.union([
  z.object({ role: z.string().max(20), area: z.string().max(40), level: z.enum(["none", "view", "edit"]) }).strict(),
  z.object({ role: z.string().max(20), reset: z.literal(true) }).strict(),
]);

/**
 * PUT /api/team/roles — the owner changes one role's access to one area ({role, area, level}) or puts a role back to
 * its defaults ({role, reset: true}). Every change is written to the audit log.
 */
export async function PUT(req: Request) {
  let scope;
  try {
    scope = await requireScope({ area: "team", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  // Deciding who sees the money is the owner's call, not an admin's.
  if (!scope.isOwner) return NextResponse.json({ error: "forbidden", detail: "Only the workspace owner can change what each role can access." }, { status: 403 });
  if (!(await rateLimitAsync(`team-roles:${scope.userId}`, 60, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });

  try {
    if ("reset" in parsed.data) {
      const areas = await resetRole(scope.orgId, parsed.data.role);
      if (areas.length > 0) {
        await recordAudit(scope, { action: "update", entity: "member_role", entityId: `${parsed.data.role}:*`, before: { access: `custom (${areas.join(", ")})` }, after: { access: "defaults" }, req });
      }
    } else {
      const change = await setRoleAreaLevel(scope.orgId, parsed.data.role, parsed.data.area, parsed.data.level);
      if (change.before !== change.after) {
        await recordAudit(scope, { action: "update", entity: "member_role", entityId: `${change.role}:${change.area}`, before: { [`${change.role} access to ${change.area}`]: change.before }, after: { [`${change.role} access to ${change.area}`]: change.after }, req });
      }
    }
  } catch (err) {
    if (err instanceof RolePermissionError) return NextResponse.json({ error: err.status === 403 ? "forbidden" : "invalid_request", detail: err.message }, { status: err.status });
    throw err;
  }
  const matrix = await loadRoleMatrix(scope.orgId);
  return NextResponse.json({ ...matrix, roles: ADJUSTABLE_ROLES, areas: adjustableAreas(), canAdjust: true });
}
