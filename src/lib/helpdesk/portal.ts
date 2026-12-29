import { formatTicketNumber, type TicketMessageRow, type TicketRow } from "./tickets";

/** What the customer portal may see of a ticket: no assignee, no internal notes, no response targets. */
export function toPortalTicket(t: TicketRow) {
  return {
    id: t.id,
    number: formatTicketNumber(t.number),
    subject: t.subject,
    status: t.status,
    priority: t.priority,
    created_at: t.created_at,
    updated_at: t.updated_at,
    resolved_at: t.resolved_at,
  };
}

/** One public message, without staff ids. Callers leave internal notes out before this. */
export function toPortalMessage(m: TicketMessageRow) {
  return {
    id: m.id,
    author_kind: m.author_kind === "customer" ? ("you" as const) : m.author_kind === "system" ? ("system" as const) : ("support" as const),
    body: m.body,
    created_at: m.created_at,
  };
}
