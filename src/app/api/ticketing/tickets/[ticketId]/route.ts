import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { ticketingErrorResponse } from "@/lib/ticketing/http";
import { getTicket, refundTicket, resendTicket, transferTicket, undoCheckIn } from "@/lib/ticketing/tickets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("refund"), reason: z.string().trim().max(300).optional() }).strict(),
  z.object({ action: z.literal("undo_checkin") }).strict(),
  z.object({ action: z.literal("resend") }).strict(),
  z.object({ action: z.literal("transfer"), name: z.string().trim().min(1).max(200), email: z.string().trim().toLowerCase().email().max(320) }).strict(),
]);

type Ctx = { params: Promise<{ ticketId: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { ticketId } = await ctx.params;
    const ticket = await getTicket(scope.dataId, ticketId);
    if (!ticket) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ ticket });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.ticket.GET");
  }
}

/** POST /api/ticketing/tickets/:id — staff actions: refund one seat, undo a check-in, resend the link, transfer. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { ticketId } = await ctx.params;
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const d = body.data;
    if (d.action === "refund") {
      const out = await refundTicket(scope.dataId, ticketId, { reason: d.reason ?? null, actorId: scope.userId });
      await recordAudit(scope, { action: "ticket.refund", entity: "event_ticket", entityId: ticketId, after: { refunded_minor: out.refunded_minor, status: out.ticket.status }, req });
      return NextResponse.json(out);
    }
    if (d.action === "undo_checkin") {
      const ticket = await undoCheckIn(scope.dataId, ticketId);
      await recordAudit(scope, { action: "ticket.checkin.undo", entity: "event_ticket", entityId: ticketId, req });
      return NextResponse.json({ ticket });
    }
    if (d.action === "resend") {
      await resendTicket(scope.dataId, ticketId);
      await recordAudit(scope, { action: "ticket.resend", entity: "event_ticket", entityId: ticketId, req });
      return NextResponse.json({ ok: true });
    }
    const out = await transferTicket(scope.dataId, ticketId, { name: d.name, email: d.email }, "staff");
    await recordAudit(scope, { action: "ticket.transfer", entity: "event_ticket", entityId: ticketId, after: { new_ticket_id: out.ticket.id, to: d.email }, req });
    return NextResponse.json({ ticket: out.ticket });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.ticket.POST");
  }
}
