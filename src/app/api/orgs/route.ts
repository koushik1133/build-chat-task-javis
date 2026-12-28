import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { loadShellOrgs } from "@/lib/nav/shell-server";

/** GET /api/orgs — workspaces the caller belongs to plus the active one. */
export async function GET() {
  let scope;
  try {
    scope = await requireScope();
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  return NextResponse.json({ orgs: await loadShellOrgs(scope.userId), activeOrgId: scope.orgId });
}
