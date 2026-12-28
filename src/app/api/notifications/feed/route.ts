import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { loadShellFeed } from "@/lib/nav/shell-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/notifications/feed — the bell's list, its unread count and the pending approvals count, in one request. */
export async function GET() {
  try {
    const scope = await requireScope();
    return NextResponse.json(await loadShellFeed(scope), { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    const res = scopeErrorResponse(err);
    if (res) return res;
    console.error("[api/notifications/feed] GET failed:", err);
    return NextResponse.json({ error: "Could not load notifications." }, { status: 500 });
  }
}
