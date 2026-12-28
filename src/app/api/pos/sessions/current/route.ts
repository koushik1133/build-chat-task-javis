import { NextResponse, type NextRequest } from "next/server";
import { posError, posScope, NO_STORE } from "@/lib/pos/http";
import { sessionDrawer } from "@/lib/pos/reports";
import { currentSession, getSessionRow } from "@/lib/pos/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/pos/sessions/current?register_id= — the open session and its drawer position, or session: null. */
export async function GET(req: NextRequest) {
  try {
    const scope = await posScope(false);
    const registerId = req.nextUrl.searchParams.get("register_id");
    if (!registerId) return NextResponse.json({ error: "invalid_query", detail: "register_id is required" }, { status: 400 });
    const session = await currentSession(scope.dataId, registerId);
    const row = session ? await getSessionRow(scope.dataId, session.id) : null;
    return NextResponse.json({ session, drawer: row ? await sessionDrawer(scope.dataId, row) : null }, { headers: NO_STORE });
  } catch (err) {
    return posError(err, "pos.sessions.current.GET");
  }
}
