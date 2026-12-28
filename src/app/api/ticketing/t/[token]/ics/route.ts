import { NextResponse, type NextRequest } from "next/server";
import { appOrigin } from "@/lib/share-tokens";
import { NO_STORE, ticketingErrorResponse, ticketingRateLimit } from "@/lib/ticketing/http";
import { buildEventIcs, eventLocationText } from "@/lib/ticketing/pure";
import { resolveTicketAccess } from "@/lib/ticketing/tickets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/ticketing/t/:token/ics — add-to-calendar file for the ticket's event. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  try {
    const limited = await ticketingRateLimit(req, "ics", 60);
    if (limited) return limited;
    const { token } = await ctx.params;
    const access = await resolveTicketAccess(token);
    if (!access) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const e = access.event;
    const ics = buildEventIcs({
      uid: `${e.id}@kernelhub-events`,
      title: e.title,
      starts_at: e.starts_at,
      ends_at: e.ends_at,
      description: [e.summary, `Your ticket: ${appOrigin()}/tickets/${token}`].filter(Boolean).join("\n\n"),
      location: eventLocationText(e),
      url: `${appOrigin()}/tickets/${token}`,
      organiser_email: e.organiser_email,
      status: e.status,
    });
    return new NextResponse(ics, { status: 200, headers: { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": `attachment; filename="${e.slug}.ics"`, ...NO_STORE } });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.t.ics");
  }
}
