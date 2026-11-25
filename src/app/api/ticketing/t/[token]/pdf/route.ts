import { NextResponse, type NextRequest } from "next/server";
import { queryOne } from "@/lib/dsql";
import { NO_STORE, ticketingErrorResponse, ticketingRateLimit } from "@/lib/ticketing/http";
import { renderTicketsPdf } from "@/lib/ticketing/pdf";
import { resolveTicketAccess } from "@/lib/ticketing/tickets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/ticketing/t/:token/pdf — printable tickets (one page per seat, signed QR). */
export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  try {
    const limited = await ticketingRateLimit(req, "pdf", 30);
    if (limited) return limited;
    const { token } = await ctx.params;
    const access = await resolveTicketAccess(token);
    if (!access || access.tickets.length === 0) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const org = await queryOne<{ name: string }>(`SELECT name FROM organizations WHERE owner_user_id = $1 ORDER BY created_at ASC LIMIT 1`, [access.dataId]).catch(() => null);
    const bytes = renderTicketsPdf(access.event, access.tickets, { name: access.event.organiser_name ?? org?.name ?? "Tickets" });
    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="tickets-${access.event.slug}.pdf"`, ...NO_STORE },
    });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.t.pdf");
  }
}
