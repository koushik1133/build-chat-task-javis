/**
 * Localised transactional messages (email subject/body, SMS text).
 *
 * Templates live in the `docs` catalog as `email.<template>.subject`,
 * `email.<template>.body` and (optionally) `email.<template>.sms`.
 * Pure: pass the locale in. Call sites pick it with `getRecipientI18n(dataId,
 * { contactId | email })` → recipient contact language → org default → en.
 *
 * English output is byte-for-byte what the call sites produced before the
 * strings were centralised.
 */
import { DEFAULT_LOCALE, EN_ALL, getMessages, interpolate, isLocale, type DocKey, type Locale, type TVars } from "./index";

type Suffixed<S extends string> = DocKey extends infer K ? (K extends `email.${infer T}.${S}` ? T : never) : never;

/** Template ids that have a subject + body. */
export type EmailTemplate = Suffixed<"subject">;
/** Template ids that have an SMS/WhatsApp text. */
export type SmsTemplate = Suffixed<"sms">;
/** Any `email.*` key (optional fragments such as a "Reason: …" line). */
export type EmailKey = Extract<DocKey, `email.${string}`>;

function docText(locale: Locale, key: string, vars?: TVars): string {
  const m = getMessages(locale, "docs") as Record<string, string | undefined>;
  const raw = m[key] ?? (EN_ALL as Record<string, string | undefined>)[key] ?? key;
  return interpolate(raw, vars);
}

function norm(locale: Locale | string | null | undefined): Locale {
  return isLocale(locale) ? locale : DEFAULT_LOCALE;
}

export interface RenderedEmail {
  locale: Locale;
  subject: string;
  body: string;
}

/** Subject + plain-text body for a template in `locale`, with `{vars}` filled in. */
export function renderEmail(template: EmailTemplate, locale: Locale | string | null | undefined, vars?: TVars): RenderedEmail {
  const l = norm(locale);
  return {
    locale: l,
    subject: docText(l, `email.${template}.subject`, vars),
    body: docText(l, `email.${template}.body`, vars),
  };
}

/** SMS / WhatsApp text for a template. */
export function renderSms(template: SmsTemplate, locale: Locale | string | null | undefined, vars?: TVars): string {
  return docText(norm(locale), `email.${template}.sms`, vars);
}

/** One localised fragment (optional lines, labels) to pass into a template as a variable. */
export function emailText(key: EmailKey, locale: Locale | string | null | undefined, vars?: TVars): string {
  return docText(norm(locale), key, vars);
}
