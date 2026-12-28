import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { ticketingErrorResponse } from "@/lib/ticketing/http";
import { TicketTypePatchSchema } from "@/lib/ticketing/pure";
import { deleteTicketType, getTicketType, publicType, updateTicketType } from "@/lib/ticketing/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; typeId: string }> };

async function owned(dataId: string, eventId: string, typeId: string) {
  const t = await getTicketType(dataId, typeId);
  return t && t.event_id === eventId ? t : null;
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id, typeId } = await ctx.params;
    const before = await owned(scope.dataId, id, typeId);
    if (!before) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const body = await parseBody(req, TicketTypePatchSchema);
    if (!body.ok) return body.res;
    const t = await updateTicketType(scope.dataId, typeId, body.data);
    await recordAudit(scope, { action: "ticket_type.update", entity: "ticket_type", entityId: typeId, before: { price_minor: before.price_minor, quantity: before.quantity, active: before.active }, after: { price_minor: t.price_minor, quantity: t.quantity, active: t.active }, req });
    return NextResponse.json({ ticket_type: publicType(t) });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.type.PATCH");
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id, typeId } = await ctx.params;
    if (!(await owned(scope.dataId, id, typeId))) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const outcome = await deleteTicketType(scope.dataId, typeId);
    await recordAudit(scope, { action: `ticket_type.${outcome === "deleted" ? "delete" : "deactivate"}`, entity: "ticket_type", entityId: typeId, req });
    return NextResponse.json({ outcome });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.type.DELETE");
  }
}
