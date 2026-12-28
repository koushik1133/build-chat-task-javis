import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { listRecentChats, loadShellFavorites, loadShellFeed, loadShellMenu, loadShellOrgs } from "@/lib/nav/shell-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/nav/bootstrap — everything the app shell needs on a page load, with the caller identified once. */
export async function GET() {
  try {
    const scope = await requireScope();
    const [menu, orgs, favorites, chats, feed] = await Promise.all([
      loadShellMenu(scope),
      loadShellOrgs(scope.userId),
      loadShellFavorites(scope),
      // Same gate as GET /api/chats.
      scope.can("knowledge") ? listRecentChats(scope.dataId) : Promise.resolve([]),
      loadShellFeed(scope),
    ]);
    return NextResponse.json({ menu, orgs, activeOrgId: scope.orgId, favorites, chats, feed }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    const res = scopeErrorResponse(err);
    if (res) return res;
    console.error("[api/nav/bootstrap] GET failed:", err);
    return NextResponse.json({ error: "Could not load the menu." }, { status: 500 });
  }
}
