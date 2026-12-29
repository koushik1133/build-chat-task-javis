import { isWorkspaceMember } from "@/lib/auth/members";
import { deliverInAppNow, enqueueNotification } from "@/lib/notifications/outbox";
import { formatTicketNumber, ticketHref, type TicketRow } from "./tickets";

/**
 * In-app news about tickets for staff. A notice for one person carries the details. A notice for everybody reaches
 * people whose role hides support tickets too, so it gives the ticket number and nothing the customer wrote.
 * Nothing here throws: the ticket or reply is already saved.
 */

const FROM: Partial<Record<TicketRow["source"], string>> = {
  portal: "It came from the customer portal.",
  widget: "It came from your website.",
};

async function send(dataId: string, ticket: TicketRow, kind: string, subject: string, body: string, member?: string): Promise<void> {
  try {
    const id = await enqueueNotification(dataId, {
      channel: "in_app",
      recipient: dataId,
      subject,
      body,
      data: { kind, category: "helpdesk", ticketId: ticket.id, href: ticketHref(ticket.id), ...(member ? { member_user_id: member } : {}) },
    });
    await deliverInAppNow(dataId, id);
  } catch (err) {
    console.error(`[helpdesk] ${kind} notice failed:`, err instanceof Error ? err.message : err);
  }
}

/** A customer opened a ticket from the portal or the website. */
export async function notifyNewTicket(dataId: string, ticket: TicketRow): Promise<void> {
  await send(dataId, ticket, "ticket.created", `New support ticket ${formatTicketNumber(ticket.number)}`, FROM[ticket.source] ?? "Open it to read it.");
}

/** A customer answered. The ticket's owner hears about it; without one, or when they have left, everybody does. */
export async function notifyCustomerReply(dataId: string, ticket: TicketRow, reply: string): Promise<void> {
  const number = formatTicketNumber(ticket.number);
  const owner = ticket.assigned_to && (await isWorkspaceMember(dataId, ticket.assigned_to).catch(() => false)) ? ticket.assigned_to : null;
  if (owner) await send(dataId, ticket, "ticket.customer_replied", `New reply on ${number} ${ticket.subject}`.slice(0, 300), reply.slice(0, 300), owner);
  else await send(dataId, ticket, "ticket.customer_replied", `New customer reply on ticket ${number}`, "Nobody is assigned to this ticket yet.");
}
