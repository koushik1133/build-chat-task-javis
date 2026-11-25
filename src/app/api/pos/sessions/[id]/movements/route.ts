import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { paramId, parseBody, posError, posScope, posWriteLimit, NO_STORE } from "@/lib/pos/http";
import { addCashMovement, authorizeCashMovement, CashMovementSchema, listCashMovements } from "@/lib/pos/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await posScope(false);
    return NextResponse.json({ movements: await listCashMovements(scope.dataId, await paramId(ctx)) }, { headers: NO_STORE });
  } catch (err) {
    return posError(err, "pos.sessions.id.movements.GET");
  }
}

/** POST — { kind: pay_in|pay_out|drop, amount_minor, reason? } while the session is open. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await posScope(true);
    const limited = await posWriteLimit(scope, "cash", 60);
    if (limited) return limited;
    const id = await paramId(ctx);
    const body = await parseBody(req, CashMovementSchema, 4_000);
    if (!body.ok) return body.res;
    const approvedBy = await authorizeCashMovement(scope.dataId, id, body.data, { userId: scope.userId, role: scope.role });
    const movement = await addCashMovement(scope.dataId, id, body.data, scope.userId);
    void recordAudit({ dataId: scope.dataId, userId: scope.userId }, { action: `pos.cash.${body.data.kind}`, entity: "pos_session", entityId: id, after: { amount_minor: body.data.amount_minor, reason: body.data.reason ?? null, approved_by: approvedBy }, req });
    return NextResponse.json({ movement }, { status: 201 });
  } catch (err) {
    return posError(err, "pos.sessions.id.movements.POST");
  }
}
