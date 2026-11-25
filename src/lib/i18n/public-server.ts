/**
 * Request-bound locale resolution for customer-facing pages (server only).
 *
 * Order: `?lang=` → kh_locale cookie (language switcher) → the contact's saved
 * language → org default locale → Accept-Language → en.
 */
import { cookies, headers } from "next/headers";
import { queryOne } from "@/lib/dsql";
import { getOrgSettings } from "@/lib/org-settings";
import { LOCALE_COOKIE, resolvePublicLocale, resolveRecipientLocale, type Locale } from "./core";
import { getI18n, type I18nBundle } from "./public";

export interface PublicLocaleInput {
  /** `searchParams.lang` (string or repeated). */
  lang?: string | string[] | null;
  /** Org data id — supplies the org default locale, currency and timezone. */
  dataId?: string | null;
  /** The recipient's saved language when already loaded… */
  contactLanguage?: string | null;
  /** …or their id, to look it up. */
  contactId?: string | null;
}

/** crm_contacts.language for a contact; null when unset or unknown. */
export async function getContactLanguage(dataId: string, contactId: string | null | undefined): Promise<string | null> {
  if (!contactId) return null;
  const row = await queryOne<{ language: string | null }>(
    `SELECT language FROM crm_contacts WHERE user_id = $1 AND id = $2`,
    [dataId, contactId]
  ).catch(() => null);
  return row?.language ?? null;
}

/** Language of the contact with this email (case-insensitive), if any. */
export async function getContactLanguageByEmail(dataId: string, email: string | null | undefined): Promise<string | null> {
  const e = (email ?? "").trim().toLowerCase();
  if (!e) return null;
  const row = await queryOne<{ language: string | null }>(
    `SELECT language FROM crm_contacts WHERE user_id = $1 AND LOWER(email) = $2 AND language IS NOT NULL LIMIT 1`,
    [dataId, e]
  ).catch(() => null);
  return row?.language ?? null;
}

async function readRequest(): Promise<{ cookieLocale: string | null; acceptLanguage: string | null; headerLang: string | null }> {
  let cookieLocale: string | null = null;
  let acceptLanguage: string | null = null;
  let headerLang: string | null = null;
  try {
    cookieLocale = (await cookies()).get(LOCALE_COOKIE)?.value ?? null;
  } catch {
    cookieLocale = null;
  }
  try {
    const h = await headers();
    acceptLanguage = h.get("accept-language");
    // Layouts cannot read searchParams; the middleware may forward the query string.
    const search = h.get("x-search");
    if (search) headerLang = new URLSearchParams(search).get("lang");
  } catch {
    acceptLanguage = null;
  }
  return { cookieLocale, acceptLanguage, headerLang };
}

/** Resolve the locale for a public page render. */
export async function getPublicLocale(input: PublicLocaleInput = {}): Promise<Locale> {
  const lang = Array.isArray(input.lang) ? input.lang[0] : input.lang;
  const [req, settings, contactLanguage] = await Promise.all([
    readRequest(),
    input.dataId ? getOrgSettings(input.dataId).catch(() => null) : null,
    input.contactLanguage ?? (input.dataId && input.contactId ? getContactLanguage(input.dataId, input.contactId) : null),
  ]);
  return resolvePublicLocale({
    lang: lang ?? req.headerLang,
    cookieLocale: req.cookieLocale,
    contactLanguage,
    orgLocale: settings?.locale ?? null,
    acceptLanguage: req.acceptLanguage,
  });
}

/**
 * Translator + formatters for a public page:
 *
 *   const i18n = await getPublicT({ lang: sp.lang, dataId, contactId });
 *   return <PublicI18n i18n={i18n}>…{i18n.t("public.quote.accept")}…</PublicI18n>;
 */
export async function getPublicT(input: PublicLocaleInput = {}): Promise<I18nBundle> {
  const [locale, settings] = await Promise.all([
    getPublicLocale(input),
    input.dataId ? getOrgSettings(input.dataId).catch(() => null) : null,
  ]);
  return getI18n(locale, { scope: "public", currency: settings?.currency, timezone: settings?.timezone });
}

/**
 * Translator + formatters for something we SEND (email, SMS, PDF): the
 * recipient's language → org default → en. Never looks at the request, so a
 * staff member's browser language cannot leak into a customer's email.
 */
export async function getRecipientI18n(
  dataId: string,
  recipient: { contactId?: string | null; email?: string | null; language?: string | null } = {}
): Promise<I18nBundle> {
  const [settings, language] = await Promise.all([
    getOrgSettings(dataId).catch(() => null),
    recipient.language ??
      (recipient.contactId
        ? getContactLanguage(dataId, recipient.contactId)
        : recipient.email
          ? getContactLanguageByEmail(dataId, recipient.email)
          : null),
  ]);
  return getI18n(resolveRecipientLocale(language, settings?.locale), {
    scope: "all",
    currency: settings?.currency,
    timezone: settings?.timezone,
  });
}
