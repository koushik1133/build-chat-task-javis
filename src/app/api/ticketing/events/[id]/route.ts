import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { ticketingErrorResponse } from "@/lib/ticketing/http";
import { EventPatchSchema } from "@/lib/ticketing/pure";
import { deleteDraftEvent, getEvent, listTicketTypes, orgSlugFor, publicType, updateEvent } from "@/lib/ticketing/store";
import { salesSummary } from "@/lib/ticketing/lifecycle";
import { listCheckinLinks } from "@/lib/ticketing/checkin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/ticketing/events/:id — event, ticket types, sales summary (revenue / sold / remaining / daily series) and door links. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { id } = await ctx.params;
    const event = await getEvent(scope.dataId, id);
    if (!event) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const [types, sales, links, org_slug] = await Promise.all([listTicketTypes(scope.dataId, id), salesSummary(scope.dataId, id), listCheckinLinks(scope.dataId, id), orgSlugFor(scope.dataId)]);
    return NextResponse.json({ event, ticket_types: types.map(publicType), sales, checkin_links: links, org_slug });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.event.GET");
  }
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, EventPatchSchema, 128_000);
    if (!body.ok) return body.res;
    const before = await getEvent(scope.dataId, id);
    const event = await updateEvent(scope.dataId, id, body.data);
    await recordAudit(scope, { action: "event.update", entity: "ticketed_event", entityId: id, before: before ? { title: before.title, starts_at: before.starts_at, capacity: before.capacity } : null, after: { title: event.title, starts_at: event.starts_at, capacity: event.capacity }, req });
    return NextResponse.json({ event });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.event.PATCH");
  }
}

/** DELETE — unsold drafts only (published events are cancelled instead). */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const ok = await deleteDraftEvent(scope.dataId, id);
    if (!ok) return NextResponse.json({ error: "not_found" }, { status: 404 });
    await recordAudit(scope, { action: "event.delete", entity: "ticketed_event", entityId: id, req });
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.event.DELETE");
  }
}
