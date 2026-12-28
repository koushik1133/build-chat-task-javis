import { formatMoney } from "@/lib/money/items";
import { emailText, renderEmail, type EmailTemplate, type RenderedEmail } from "@/lib/i18n/email";
import type { I18nBundle } from "@/lib/i18n/public";
import type { TVars } from "@/lib/i18n";
import { eventLocationText, formatEventWhen, type EventDTO } from "./pure";

/**
 * Ticket emails in the recipient's language. English output is byte-for-byte what was sent before the
 * strings moved to the catalog: English keeps its own date and money formats, other languages use theirs.
 */

export type MessageI18n = Pick<I18nBundle, "locale" | "tag" | "tn" | "fmt">;

export function ticketWhen(i18n: MessageI18n, e: EventDTO): string {
  return i18n.locale === "en" ? formatEventWhen(e) : formatEventWhen(e, i18n.tag);
}

export function ticketWhere(i18n: MessageI18n, e: EventDTO): string {
  return eventLocationText(e, {
    online: emailText("email.ticket.online", i18n.locale),
    placeAndOnline: (place) => emailText("email.ticket.placeAndOnline", i18n.locale, { place }),
    hybrid: emailText("email.ticket.hybrid", i18n.locale),
    tba: emailText("email.ticket.venueTba", i18n.locale),
  });
}

export function ticketMoney(i18n: MessageI18n, minor: number, currency: string): string {
  return i18n.locale === "en" ? formatMoney(minor, currency) : i18n.fmt.money(minor, currency);
}

export function ticketMail(i18n: MessageI18n, template: Extract<EmailTemplate, `ticket${string}`>, vars: TVars): RenderedEmail {
  return renderEmail(template, i18n.locale, vars);
}

/** "2 tickets (order ORD-1, $20.00)" */
export function ticketCountLine(i18n: MessageI18n, count: number, order: { number: string; amount: string }): string {
  return i18n.tn("email.ticketsBuyer.countLine", count, order);
}
