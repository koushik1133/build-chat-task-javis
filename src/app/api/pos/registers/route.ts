import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { parseBody, posError, posScope, posSetupScope, posWriteLimit, NO_STORE } from "@/lib/pos/http";
import { createRegister, listRegisters, RegisterInputSchema } from "@/lib/pos/registers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/pos/registers?all=1 — registers (active only unless all=1). */
export async function GET(req: NextRequest) {
  try {
    const scope = await posScope(false);
    const registers = await listRegisters(scope.dataId, { includeInactive: req.nextUrl.searchParams.get("all") === "1" });
    return NextResponse.json({ registers }, { headers: NO_STORE });
  } catch (err) {
    return posError(err, "pos.registers.GET");
  }
}

/** POST /api/pos/registers — create a register at a stock location. */
export async function POST(req: NextRequest) {
  try {
    const scope = await posSetupScope();
    const limited = await posWriteLimit(scope, "registers", 30);
    if (limited) return limited;
    const body = await parseBody(req, RegisterInputSchema, 16_000);
    if (!body.ok) return body.res;
    const register = await createRegister(scope.dataId, body.data);
    void recordAudit({ dataId: scope.dataId, userId: scope.userId }, { action: "pos.register.created", entity: "pos_register", entityId: register.id, after: { name: register.name, location_id: register.location_id }, req });
    return NextResponse.json({ register }, { status: 201 });
  } catch (err) {
    return posError(err, "pos.registers.POST");
  }
}
