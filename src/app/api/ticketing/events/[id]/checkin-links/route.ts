import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { ticketingErrorResponse } from "@/lib/ticketing/http";
import { createCheckinLink, listCheckinLinks, revokeCheckinLink } from "@/lib/ticketing/checkin";
import { getEvent } from "@/lib/ticketing/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const CreateBody = z.object({ label: z.string().trim().min(1).max(120), gate: z.string().trim().max(60).optional() }).strict();
const RevokeBody = z.object({ link_id: z.string().min(1).max(100) }).strict();

export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { id } = await ctx.params;
    if (!(await getEvent(scope.dataId, id))) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ links: await listCheckinLinks(scope.dataId, id) });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.links.GET");
  }
}

/** POST — new door-staff link (/checkin/<token>); the URL is returned once. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, CreateBody);
    if (!body.ok) return body.res;
    const out = await createCheckinLink(scope.dataId, id, body.data, scope.userId);
    await recordAudit(scope, { action: "event.checkin_link.create", entity: "ticketed_event", entityId: id, after: { link_id: out.link.id, label: out.link.label, gate: out.link.gate }, req });
    return NextResponse.json({ link: out.link, url: out.url }, { status: 201 });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.links.POST");
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, RevokeBody);
    if (!body.ok) return body.res;
    const links = await listCheckinLinks(scope.dataId, id);
    if (!links.some((l) => l.id === body.data.link_id)) return NextResponse.json({ error: "not_found" }, { status: 404 });
    await revokeCheckinLink(scope.dataId, body.data.link_id);
    await recordAudit(scope, { action: "event.checkin_link.revoke", entity: "ticketed_event", entityId: id, after: { link_id: body.data.link_id }, req });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.links.DELETE");
  }
}
