import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { emailTicketReply } from "@/lib/helpdesk/reply-email";
import { addMessage, getTicketRow } from "@/lib/helpdesk/tickets";
import { MessageSchema, errorResponse, parseBody } from "@/lib/helpdesk/http";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/helpdesk/tickets/[id]/messages — { body, is_internal }
 * Public replies are emailed to the requester through the notification outbox, with a portal link to answer on.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "helpdesk", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, MessageSchema);
    if (!body.ok) return body.res;
    const existing = await getTicketRow(scope.dataId, id);
    if (!existing) return NextResponse.json({ error: "not_found" }, { status: 404 });

    const { message, ticket } = await addMessage(scope.dataId, id, {
      author_kind: "agent",
      author_id: scope.userId,
      body: body.data.body,
      is_internal: body.data.is_internal ?? false,
    });

    const emailed = await emailTicketReply(scope.dataId, ticket, message, { org: scope.orgName });
    return NextResponse.json({ message, ticket, emailed }, { status: 201 });
  } catch (err) {
    return errorResponse(err, "helpdesk.messages.POST");
  }
}
