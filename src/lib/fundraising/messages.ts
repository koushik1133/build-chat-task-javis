import { emailText, type EmailTemplate } from "@/lib/i18n/email";
import type { I18nBundle } from "@/lib/i18n/public";
import type { Locale, TVars } from "@/lib/i18n";
import { DEFAULT_THANK_YOU, TEMPLATE_VARS, tributePhrase, type ThankYouTemplate, type ThankYouTemplates, type TributeKind } from "./pure";

/**
 * Donor emails in the donor's language. Only the built-in templates are translated; text an organisation
 * wrote itself is sent as written, with English labels around its variables as before.
 */

type DonorTemplate = Extract<EmailTemplate, `donation${string}`>;

/** The catalog uses {name}; the fundraising renderer uses {{name}}. */
const TOKENS: TVars = Object.fromEntries(TEMPLATE_VARS.map((v) => [v, `{{${v}}}`]));

/** A built-in template in `locale`, ready for `renderTemplate`. `fixed` fills values that are not template variables. */
export function donorTemplate(template: DonorTemplate, locale: Locale, fixed: TVars = {}): ThankYouTemplate {
  const vars = { ...TOKENS, ...fixed };
  return { subject: emailText(`email.${template}.subject`, locale, vars), body: emailText(`email.${template}.body`, locale, vars) };
}

const THANKS: Record<keyof ThankYouTemplates, DonorTemplate> = { one_time: "donationThanks", recurring: "donationRecurring", tribute: "donationTribute" };

/** The stored template, or its translation while the organisation still uses the built-in wording. */
export function localiseThankYou(kind: keyof ThankYouTemplates, stored: ThankYouTemplate, locale: Locale): { tpl: ThankYouTemplate; locale: Locale } {
  const builtIn = stored.subject === DEFAULT_THANK_YOU[kind].subject && stored.body === DEFAULT_THANK_YOU[kind].body;
  return builtIn ? { tpl: donorTemplate(THANKS[kind], locale), locale } : { tpl: stored, locale: "en" };
}

export function giftInterval(interval: string | null | undefined, locale: Locale): string {
  if (!interval) return "";
  return interval === "month" || interval === "year" ? emailText(`email.donation.interval.${interval}`, locale) : interval;
}

export function tributeText(kind: TributeKind, name: string, locale: Locale): string {
  return locale === "en" ? tributePhrase(kind, name) : emailText(kind === "memory" ? "email.donation.inMemory" : "email.donation.inHonour", locale, { name: name.trim() });
}

/** English keeps the format these emails always had (`english`); other languages use their own. */
export function donorMoney(i18n: Pick<I18nBundle, "fmt">, locale: Locale, minor: number, currency: string, english: string): string {
  return locale === "en" ? english : i18n.fmt.money(minor, currency);
}
