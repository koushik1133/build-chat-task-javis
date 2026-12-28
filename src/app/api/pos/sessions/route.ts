import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { parseBody, posError, posScope, posWriteLimit, NO_STORE } from "@/lib/pos/http";
import { listSessions, OpenSessionSchema, openSession } from "@/lib/pos/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/pos/sessions?register_id=&status=open|closed&limit= */
export async function GET(req: NextRequest) {
  try {
    const scope = await posScope(false);
    const sp = req.nextUrl.searchParams;
    const status = sp.get("status");
    const sessions = await listSessions(scope.dataId, { registerId: sp.get("register_id"), status: status === "open" || status === "closed" ? status : null, limit: Number(sp.get("limit")) || 50 });
    return NextResponse.json({ sessions }, { headers: NO_STORE });
  } catch (err) {
    return posError(err, "pos.sessions.GET");
  }
}

/** POST /api/pos/sessions — open a session with a float. 409 when one is already open. */
export async function POST(req: NextRequest) {
  try {
    const scope = await posScope(true);
    const limited = await posWriteLimit(scope, "sessions", 30);
    if (limited) return limited;
    const body = await parseBody(req, OpenSessionSchema, 4_000);
    if (!body.ok) return body.res;
    const session = await openSession(scope.dataId, body.data, scope.userId);
    void recordAudit({ dataId: scope.dataId, userId: scope.userId }, { action: "pos.session.opened", entity: "pos_session", entityId: session.id, after: { register_id: session.register_id, opening_float_minor: session.opening_float_minor }, req });
    return NextResponse.json({ session }, { status: 201 });
  } catch (err) {
    return posError(err, "pos.sessions.POST");
  }
}
