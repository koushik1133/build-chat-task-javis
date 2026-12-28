import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { addMessage, formatTicketNumber, getTicketRow } from "@/lib/helpdesk/tickets";
import { MessageSchema, errorResponse, parseBody } from "@/lib/helpdesk/http";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { renderEmail } from "@/lib/i18n/email";
import { getRecipientI18n } from "@/lib/i18n/public-server";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/helpdesk/tickets/[id]/messages — { body, is_internal }
 * Public replies are emailed to the requester through the notification outbox.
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

    let emailed = false;
    if (!message.is_internal && ticket.requester_email) {
      try {
        // The reply text is the agent's own words; only the chrome around it follows the requester's language.
        const i18n = await getRecipientI18n(scope.dataId, { contactId: ticket.contact_id, email: ticket.requester_email });
        const msg = renderEmail("ticketReply", i18n.locale, { subject: ticket.subject, number: formatTicketNumber(ticket.number), message: message.body, org: scope.orgName });
        await enqueueNotification(scope.dataId, {
          channel: "email",
          recipient: ticket.requester_email,
          subject: msg.subject,
          body: msg.body,
          data: { ticketId: ticket.id, messageId: message.id, kind: "ticket.reply", locale: i18n.locale },
        });
        emailed = true;
      } catch (err) {
        console.error("[helpdesk] reply email enqueue failed:", err);
      }
    }
    return NextResponse.json({ message, ticket, emailed }, { status: 201 });
  } catch (err) {
    return errorResponse(err, "helpdesk.messages.POST");
  }
}
