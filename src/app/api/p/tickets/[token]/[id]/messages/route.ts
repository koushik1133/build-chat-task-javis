import { NextResponse, type NextRequest } from "next/server";
import { PortalReplySchema } from "@/lib/helpdesk/http";
import { notifyCustomerReply } from "@/lib/helpdesk/notices";
import { toPortalMessage, toPortalTicket } from "@/lib/helpdesk/portal";
import { TicketClosedError, addMessage, getTicketRow } from "@/lib/helpdesk/tickets";
import { parseBody, publicRateLimit } from "@/lib/money/http";
import { authPortalToken } from "@/lib/portal-auth";
import { rateLimitAsync } from "@/lib/request-limits";
import { isUuid } from "@/lib/uuid";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ token: string; id: string }> };

const notFound = () => NextResponse.json({ error: "not_found" }, { status: 404 });
const slowDown = (seconds: number) => NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": String(seconds) } });

/**
 * POST /api/p/tickets/[token]/[id]/messages: { body } adds the customer's reply to one of their own tickets.
 * A ticket waiting for them, or marked resolved, opens again. A closed one answers 409.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const limited = await publicRateLimit(req, "ticket-reply", 20);
    if (limited) return limited;
    const { token, id } = await ctx.params;
    const auth = await authPortalToken(token);
    if (!auth || !isUuid(id)) return notFound();
    // Per customer, not per link: one customer can hold several live links.
    const who = `${auth.dataId}:${auth.contactId}`;
    if (!(await rateLimitAsync(`p:tickets:reply:${who}`, 6, 60_000)).allowed) return slowDown(60);
    if (!(await rateLimitAsync(`p:tickets:reply-hr:${who}`, 40, 3_600_000)).allowed) return slowDown(3600);

    const body = await parseBody(req, PortalReplySchema);
    if (!body.ok) return body.res;
    const ticket = await getTicketRow(auth.dataId, id);
    if (!ticket || ticket.contact_id !== auth.contactId) return notFound();

    const saved = await addMessage(auth.dataId, id, { author_kind: "customer", author_id: auth.contactId, body: body.data.body, refuse_closed: true });
    await notifyCustomerReply(auth.dataId, saved.ticket, saved.message.body);
    return NextResponse.json({ ticket: toPortalTicket(saved.ticket), message: toPortalMessage(saved.message) }, { status: 201 });
  } catch (err) {
    if (err instanceof TicketClosedError) {
      return NextResponse.json({ error: "ticket_closed", detail: "This request is closed. Please open a new one." }, { status: 409 });
    }
    console.error("[portal.tickets] reply failed:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
