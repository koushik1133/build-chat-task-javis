import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { ticketingErrorResponse } from "@/lib/ticketing/http";
import { cancelEvent, publishEvent, unpublishEvent } from "@/lib/ticketing/lifecycle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z
  .object({ action: z.enum(["publish", "unpublish", "cancel"]), reason: z.string().trim().max(500).optional(), notify: z.boolean().optional() })
  .strict();

/** POST /api/ticketing/events/:id/status — publish, back to draft, or cancel (refunds every paid order and emails holders). */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    if (body.data.action === "publish") {
      const event = await publishEvent(scope.dataId, id, scope.userId);
      await recordAudit(scope, { action: "event.publish", entity: "ticketed_event", entityId: id, after: { status: event.status }, req });
      return NextResponse.json({ event });
    }
    if (body.data.action === "unpublish") {
      const event = await unpublishEvent(scope.dataId, id);
      await recordAudit(scope, { action: "event.unpublish", entity: "ticketed_event", entityId: id, after: { status: event.status }, req });
      return NextResponse.json({ event });
    }
    const result = await cancelEvent(scope.dataId, id, { reason: body.data.reason ?? null, notify: body.data.notify, actorId: scope.userId });
    await recordAudit(scope, { action: "event.cancel", entity: "ticketed_event", entityId: id, after: { status: result.event.status, orders: result.orders, refunded_minor: result.refunded_minor, failures: result.failures.length }, req });
    return NextResponse.json(result);
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.event.status");
  }
}
