import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { parseBody } from "@/lib/money/http";
import { NO_STORE, ticketingErrorResponse, ticketingRateLimit } from "@/lib/ticketing/http";
import { buildHolderView } from "@/lib/ticketing/public";
import { resolveTicketAccess, transferTicket } from "@/lib/ticketing/tickets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };

/** GET /api/ticketing/t/:token — the holder's (or buyer's) tickets with signed QR codes. */
export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const limited = await ticketingRateLimit(req, "ticket", 120);
    if (limited) return limited;
    const { token } = await ctx.params;
    const access = await resolveTicketAccess(token);
    if (!access) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    return NextResponse.json(buildHolderView(access), { headers: NO_STORE });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.t.GET");
  }
}

const TransferBody = z.object({ ticket_id: z.string().min(1).max(100).optional(), name: z.string().trim().min(1).max(200), email: z.string().trim().toLowerCase().email().max(320) }).strict();

/** POST /api/ticketing/t/:token — transfer a seat to someone else (the link itself is the proof of holding it). */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const limited = await ticketingRateLimit(req, "transfer", 10);
    if (limited) return limited;
    const { token } = await ctx.params;
    const access = await resolveTicketAccess(token);
    if (!access) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const body = await parseBody(req, TransferBody);
    if (!body.ok) return body.res;
    const target = body.data.ticket_id ? access.tickets.find((t) => t.id === body.data.ticket_id) : access.tickets.length === 1 ? access.tickets[0] : undefined;
    if (!target) return NextResponse.json({ error: "ticket_required", detail: "Choose which ticket to transfer" }, { status: 400, headers: NO_STORE });
    const out = await transferTicket(access.dataId, target.id, { name: body.data.name, email: body.data.email });
    return NextResponse.json({ ok: true, ticket: { holder_name: out.ticket.holder_name, holder_email: out.ticket.holder_email } }, { headers: NO_STORE });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.t.POST");
  }
}
