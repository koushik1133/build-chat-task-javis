import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { paramId, parseBody, posError, posScope, posWriteLimit } from "@/lib/pos/http";
import { closeSession, CloseSessionSchema } from "@/lib/pos/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/pos/sessions/[id]/close — { counted_cash_minor, denominations?, notes? } → session + Z report. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await posScope(true);
    const limited = await posWriteLimit(scope, "close", 20);
    if (limited) return limited;
    const id = await paramId(ctx);
    const body = await parseBody(req, CloseSessionSchema, 8_000);
    if (!body.ok) return body.res;
    const result = await closeSession(scope.dataId, id, body.data, scope.userId);
    void recordAudit({ dataId: scope.dataId, userId: scope.userId }, { action: "pos.session.closed", entity: "pos_session", entityId: id, after: { counted_cash_minor: body.data.counted_cash_minor, expected_cash_minor: result.session.expected_cash_minor, variance_minor: result.session.variance_minor }, req });
    return NextResponse.json(result);
  } catch (err) {
    return posError(err, "pos.sessions.id.close.POST");
  }
}
