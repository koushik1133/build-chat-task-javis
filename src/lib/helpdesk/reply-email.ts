import { queryOne } from "@/lib/dsql";
import { emailText, renderEmail } from "@/lib/i18n/email";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { appOrigin, issueShareToken } from "@/lib/share-tokens";
import { formatTicketNumber, type TicketMessageRow, type TicketRow } from "./tickets";

const LINK_DAYS = 14;

/**
 * A fresh link to this ticket in the customer's portal, or null. Whoever holds a portal link acts as that customer,
 * saved card included, so it only ever goes to the address on the customer's own record.
 */
async function portalLink(dataId: string, ticket: TicketRow): Promise<string | null> {
  if (!ticket.contact_id || !ticket.requester_email || ticket.status === "closed") return null;
  try {
    const contact = await queryOne<{ email: string | null }>(
      `SELECT email FROM crm_contacts WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL`,
      [dataId, ticket.contact_id]
    );
    const own = contact?.email?.trim().toLowerCase();
    if (!own || own !== ticket.requester_email.trim().toLowerCase()) return null;
    const link = await issueShareToken(dataId, "portal", ticket.contact_id, LINK_DAYS);
    return `${appOrigin()}/p/c/${link.token}?ticket=${encodeURIComponent(ticket.id)}`;
  } catch (err) {
    console.error("[helpdesk] portal link failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

/** Queue the email that carries a public reply to the customer. Returns whether one was queued; never throws. */
export async function emailTicketReply(
  dataId: string,
  ticket: TicketRow,
  message: TicketMessageRow,
  opts: { org: string; data?: Record<string, unknown> }
): Promise<boolean> {
  if (message.is_internal || !ticket.requester_email) return false;
  try {
    // The reply is the sender's own words; only what surrounds it follows the customer's language.
    const { locale } = await getRecipientI18n(dataId, { contactId: ticket.contact_id, email: ticket.requester_email });
    const url = await portalLink(dataId, ticket);
    const text = url ? `${message.body}\n\n${emailText("email.ticketReply.portal", locale, { url })}` : message.body;
    const mail = renderEmail("ticketReply", locale, { subject: ticket.subject, number: formatTicketNumber(ticket.number), message: text, org: opts.org });
    await enqueueNotification(dataId, {
      channel: "email",
      recipient: ticket.requester_email,
      subject: mail.subject,
      body: mail.body,
      data: { ticketId: ticket.id, messageId: message.id, kind: "ticket.reply", locale, ...opts.data },
    });
    return true;
  } catch (err) {
    console.error("[helpdesk] reply email failed:", err instanceof Error ? err.message : err);
    return false;
  }
}
