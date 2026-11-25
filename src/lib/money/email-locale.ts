import { getI18n, type I18nBundle } from "@/lib/i18n/public";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import { emailText } from "@/lib/i18n/email";
import { formatMoney } from "./items";

/**
 * Locale helpers for customer-facing transactional emails (quotes, invoices,
 * reminders, e-sign, memberships, gift cards).
 *
 * English keeps the formatters the messages always used (`formatMoney` from
 * ./items, `Date#toDateString`), so English output stays byte-for-byte what it
 * was; every other locale uses the recipient's Intl formatters.
 */

type Formatting = Pick<I18nBundle, "locale" | "fmt">;

/** Recipient language → org default → en. Never throws: a failed lookup sends English. */
export async function recipientI18n(
  dataId: string,
  recipient: { contactId?: string | null; email?: string | null } = {}
): Promise<I18nBundle> {
  try {
    return await getRecipientI18n(dataId, recipient);
  } catch {
    return getI18n("en", { scope: "all" });
  }
}

/** An amount inside a message. */
export function emailMoney(i18n: Formatting, minor: number, currency: string): string {
  return i18n.locale === "en" ? formatMoney(minor, currency) : i18n.fmt.money(minor, currency);
}

/** A calendar date inside a message ("Wed Nov 11 2026" in English). */
export function emailDate(i18n: Formatting, input: string | number | Date): string {
  return i18n.locale === "en" ? new Date(input).toDateString() : i18n.fmt.date(input, { dateStyle: "long" });
}

/** "Hello Ana," / "Hello," in the recipient's language. */
export function emailGreeting(locale: string, name: string | null | undefined): string {
  return name ? emailText("email.customerGreeting.named", locale, { name }) : emailText("email.customerGreeting.anon", locale);
}
