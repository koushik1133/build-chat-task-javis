import { NextResponse, type NextRequest } from "next/server";
import { clientIp, parseBody } from "@/lib/money/http";
import { NO_STORE, ticketingErrorResponse, ticketingRateLimit } from "@/lib/ticketing/http";
import { checkoutHold } from "@/lib/ticketing/checkout";
import { TicketCheckoutSchema } from "@/lib/ticketing/pure";
import { getEventBySlug, resolveOrgBySlug } from "@/lib/ticketing/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/ticketing/public/:org/:slug/checkout — turn a hold into an order
 * (channel 'events') + invoice and return the payment link. Free orders are
 * confirmed immediately (`pay_url` null). `tickets_url` is the buyer's link.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ org: string; slug: string }> }) {
  try {
    const limited = await ticketingRateLimit(req, "checkout", 20);
    if (limited) return limited;
    const { org, slug } = await ctx.params;
    const o = await resolveOrgBySlug(org);
    const event = o ? await getEventBySlug(o.dataId, slug) : null;
    if (!o || !event || event.status === "draft") return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const body = await parseBody(req, TicketCheckoutSchema, 64_000);
    if (!body.ok) return body.res;
    const out = await checkoutHold(o.dataId, event, body.data, { ip: clientIp(req), ua: req.headers.get("user-agent")?.slice(0, 300) ?? null });
    return NextResponse.json(
      { order: { number: out.order.number, status: out.order.status, total_minor: out.order.total_minor, tax_minor: out.order.tax_minor, currency: out.order.currency }, pay_url: out.pay_url, tickets_url: out.tickets_url },
      { status: 201, headers: NO_STORE }
    );
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.public.checkout");
  }
}
