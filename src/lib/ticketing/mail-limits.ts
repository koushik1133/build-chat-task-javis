import { rateLimitAsync } from "@/lib/request-limits";

/**
 * Limits on ticket emails to addresses a visitor typed in, so an event page cannot be used to flood a stranger's
 * inbox in the business's name. Counted apart from appointment bookings: a busy event must not stop those.
 */

const HOUR = 3_600_000;
/** Ticket emails one address may get from one business in an hour. */
export const TICKET_MAILS_PER_ADDRESS = 6;
/** Free orders one business may confirm by email in an hour: high, because a popular free event goes quickly. */
export const FREE_ORDERS_PER_BUSINESS = 1_000;
/** Emails to other people an hour: attendees named by a buyer, and transfers. */
export const GUEST_MAILS_PER_BUSINESS = 500;

async function allowed(dataId: string, email: string, bucket: string, perBusiness: number): Promise<boolean> {
  // The address first: requests refused for one inbox must not use up the whole business's share.
  if (!(await rateLimitAsync(`ticket-email:${dataId}:${email.trim().toLowerCase()}`, TICKET_MAILS_PER_ADDRESS, HOUR)).allowed) return false;
  return (await rateLimitAsync(`${bucket}:${dataId}`, perBusiness, HOUR)).allowed;
}

/** The buyer of a free order. A paid order's buyer is never limited: they always get what they paid for. */
export function freeOrderMailAllowed(dataId: string, email: string): Promise<boolean> {
  return allowed(dataId, email, "ticket-free-orders", FREE_ORDERS_PER_BUSINESS);
}

/** Anyone else: an attendee the buyer named, or the person a ticket is passed to. */
export function guestTicketMailAllowed(dataId: string, email: string): Promise<boolean> {
  return allowed(dataId, email, "ticket-guest-mails", GUEST_MAILS_PER_BUSINESS);
}
