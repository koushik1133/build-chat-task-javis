import { NextResponse, type NextRequest } from "next/server";
import { NO_STORE, ticketingErrorResponse, ticketingRateLimit } from "@/lib/ticketing/http";
import { publicEventSummary } from "@/lib/ticketing/public";
import { listPublicEvents, resolveOrgBySlug } from "@/lib/ticketing/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/ticketing/public/:org — upcoming public events (no auth). */
export async function GET(req: NextRequest, ctx: { params: Promise<{ org: string }> }) {
  try {
    const limited = await ticketingRateLimit(req, "list", 120);
    if (limited) return limited;
    const { org } = await ctx.params;
    const o = await resolveOrgBySlug(org);
    if (!o) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const events = await listPublicEvents(o.dataId);
    return NextResponse.json({ org: { name: o.name, slug: o.slug }, events: events.map(publicEventSummary) }, { headers: NO_STORE });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.public.list");
  }
}
