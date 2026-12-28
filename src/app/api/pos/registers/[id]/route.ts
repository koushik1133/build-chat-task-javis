import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { paramId, parseBody, posError, posScope, posSetupScope, NO_STORE } from "@/lib/pos/http";
import { archiveRegister, getRegister, RegisterPatchSchema, updateRegister } from "@/lib/pos/registers";
import { currentSession } from "@/lib/pos/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await posScope(false);
    const register = await getRegister(scope.dataId, await paramId(ctx));
    if (!register) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ register, session: await currentSession(scope.dataId, register.id) }, { headers: NO_STORE });
  } catch (err) {
    return posError(err, "pos.registers.id.GET");
  }
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await posSetupScope();
    const id = await paramId(ctx);
    const body = await parseBody(req, RegisterPatchSchema, 16_000);
    if (!body.ok) return body.res;
    const register = await updateRegister(scope.dataId, id, body.data);
    void recordAudit({ dataId: scope.dataId, userId: scope.userId }, { action: "pos.register.updated", entity: "pos_register", entityId: id, after: body.data as Record<string, unknown>, req });
    return NextResponse.json({ register });
  } catch (err) {
    return posError(err, "pos.registers.id.PATCH");
  }
}

/** DELETE archives (registers with history are never removed). */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await posSetupScope();
    const id = await paramId(ctx);
    const register = await archiveRegister(scope.dataId, id);
    void recordAudit({ dataId: scope.dataId, userId: scope.userId }, { action: "pos.register.archived", entity: "pos_register", entityId: id, req });
    return NextResponse.json({ register });
  } catch (err) {
    return posError(err, "pos.registers.id.DELETE");
  }
}
