import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { AREAS, type Area } from "@/lib/auth/roles";
import { getWorkspaceBusinessType } from "@/lib/business-type/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/nav/menu — what the sidebar needs to decide its links: the caller's view access per area and the workspace's business type. */
export async function GET() {
  let scope;
  try {
    scope = await requireScope({});
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const can: Partial<Record<Area, boolean>> = {};
  for (const a of AREAS) can[a] = scope.can(a);
  const businessType = await getWorkspaceBusinessType(scope.dataId).catch(() => null);
  return NextResponse.json({ role: scope.role, can, businessType }, { headers: { "Cache-Control": "private, no-store" } });
}
