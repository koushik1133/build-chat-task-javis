import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { paramId, parseBody, posError, posSetupScope } from "@/lib/pos/http";
import { roleIsManager, setPosManager, setStaffPin } from "@/lib/pos/pins";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ pin: z.string().regex(/^\d{4,6}$/, "A PIN is 4 to 6 digits").nullable().optional(), manager: z.boolean().optional() }).strict();

/** PUT — set / clear a staff PIN and the POS-manager flag. Workspace managers and above only. */
export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await posSetupScope();
    if (!roleIsManager(scope.role)) return NextResponse.json({ error: "forbidden", detail: "Only managers can set POS PINs" }, { status: 403 });
    const id = await paramId(ctx);
    const body = await parseBody(req, Body, 1_000);
    if (!body.ok) return body.res;
    let staff = body.data.pin !== undefined ? await setStaffPin(scope.dataId, id, body.data.pin, { manager: body.data.manager }) : null;
    if (!staff && body.data.manager !== undefined) staff = await setPosManager(scope.dataId, id, body.data.manager);
    if (!staff) return NextResponse.json({ error: "invalid_body", detail: "Nothing to change" }, { status: 400 });
    void recordAudit({ dataId: scope.dataId, userId: scope.userId }, { action: "pos.pin.set", entity: "staff", entityId: id, after: { has_pin: staff.has_pin, manager: staff.manager }, req });
    return NextResponse.json({ staff });
  } catch (err) {
    return posError(err, "pos.staff.id.pin.PUT");
  }
}
