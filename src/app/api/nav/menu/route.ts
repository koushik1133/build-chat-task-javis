import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { loadShellMenu } from "@/lib/nav/shell-server";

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
  return NextResponse.json({ role: scope.role, ...(await loadShellMenu(scope)) }, { headers: { "Cache-Control": "private, no-store" } });
}
