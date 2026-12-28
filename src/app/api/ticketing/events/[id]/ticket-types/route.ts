import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { ticketingErrorResponse } from "@/lib/ticketing/http";
import { TicketTypeInputSchema } from "@/lib/ticketing/pure";
import { createTicketType, getEvent, listTicketTypes, publicType } from "@/lib/ticketing/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { id } = await ctx.params;
    if (!(await getEvent(scope.dataId, id))) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ ticket_types: (await listTicketTypes(scope.dataId, id)).map(publicType) });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.types.GET");
  }
}

export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, TicketTypeInputSchema);
    if (!body.ok) return body.res;
    const t = await createTicketType(scope.dataId, id, body.data);
    await recordAudit(scope, { action: "ticket_type.create", entity: "ticket_type", entityId: t.id, after: { event_id: id, name: t.name, price_minor: t.price_minor, quantity: t.quantity }, req });
    return NextResponse.json({ ticket_type: publicType(t) }, { status: 201 });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.types.POST");
  }
}
