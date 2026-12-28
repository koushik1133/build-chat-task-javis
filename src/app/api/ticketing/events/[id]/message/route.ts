import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { ticketingErrorResponse } from "@/lib/ticketing/http";
import { createAttendeeAudience, messageAttendees } from "@/lib/ticketing/lifecycle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("update"), subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(10_000), include_checked_in: z.boolean().optional() }).strict(),
  z.object({ mode: z.literal("audience") }).strict(),
]);

/**
 * POST /api/ticketing/events/:id/message
 *   mode "update"   — operational email to every ticket holder (transactional)
 *   mode "audience" — create a consent-filtered Marketing audience of attendees for promotional campaigns
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, Body, 32_000);
    if (!body.ok) return body.res;
    if (body.data.mode === "audience") {
      const audience = await createAttendeeAudience(scope.dataId, id);
      await recordAudit(scope, { action: "event.audience.create", entity: "ticketed_event", entityId: id, after: { audience_id: audience.id, size: audience.size }, req });
      return NextResponse.json({ audience }, { status: 201 });
    }
    const out = await messageAttendees(scope.dataId, id, body.data);
    await recordAudit(scope, { action: "event.attendees.message", entity: "ticketed_event", entityId: id, after: { subject: body.data.subject, sent: out.sent }, req });
    return NextResponse.json(out);
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.message.POST");
  }
}
