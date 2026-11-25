import { NextResponse, type NextRequest } from "next/server";
import { NO_STORE, ticketingErrorResponse, ticketingRateLimit } from "@/lib/ticketing/http";
import { unlockedBy } from "@/lib/ticketing/holds";
import { buildPublicEvent } from "@/lib/ticketing/public";
import { getEventBySlug, listTicketTypes, resolveOrgBySlug } from "@/lib/ticketing/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/ticketing/public/:org/:slug?code= — event details, agenda and live ticket availability (no auth). Drafts are invisible. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ org: string; slug: string }> }) {
  try {
    const limited = await ticketingRateLimit(req, "detail", 240);
    if (limited) return limited;
    const { org, slug } = await ctx.params;
    const o = await resolveOrgBySlug(org);
    const event = o ? await getEventBySlug(o.dataId, slug) : null;
    if (!o || !event || event.status === "draft") return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const code = req.nextUrl.searchParams.get("code")?.slice(0, 60) ?? undefined;
    if (code) {
      // Checked before the code is evaluated: limiting only wrong answers would let a guesser spot the right one past the limit.
      const guess = await ticketingRateLimit(req, "code", 20);
      if (guess) return guess;
    }
    const unlocked = code ? unlockedBy(await listTicketTypes(o.dataId, event.id), code) : new Set<string>();
    const pub = await buildPublicEvent(o.dataId, event, unlocked);
    return NextResponse.json({ org: { name: o.name, slug: o.slug }, event: pub, code_accepted: code ? unlocked.size > 0 : null }, { headers: NO_STORE });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.public.detail");
  }
}
