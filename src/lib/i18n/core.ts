/**
 * i18n primitives — client-safe and catalog-free.
 *
 * Client components import from here (or `@/components/i18n/provider`) so the
 * browser bundle never carries every locale's catalog. Catalog access
 * (`getMessages`, `t`, `tn`) lives in `./index`; request-bound helpers in
 * `./server` and `./public-server`.
 */

export const LOCALES = ["en", "es", "hi", "fr", "de", "pt", "ar", "id", "ja", "zh"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";

/** Native names — shown in language pickers so speakers recognise their own language. */
export const LOCALE_LABELS: Record<Locale, string> = {
  en: "English",
  es: "Español",
  hi: "हिन्दी",
  fr: "Français",
  de: "Deutsch",
  pt: "Português (Brasil)",
  ar: "العربية",
  id: "Bahasa Indonesia",
  ja: "日本語",
  zh: "简体中文",
};

/** Cookie that stores the browser's own language preference (app and public pages). */
export const LOCALE_COOKIE = "kh_locale";

/** Locales written right-to-left. */
export const RTL_LOCALES: readonly Locale[] = ["ar"];

export type Dir = "ltr" | "rtl";

export function isLocale(v: unknown): v is Locale {
  return typeof v === "string" && (LOCALES as readonly string[]).includes(v);
}

/** Coerce any BCP-47 tag ("es-MX", "pt_BR", "zh-Hans-CN", "EN") to a supported locale, or null. */
export function toLocale(tag: string | null | undefined): Locale | null {
  if (!tag) return null;
  const base = tag.trim().toLowerCase().split(/[-_]/)[0];
  return isLocale(base) ? base : null;
}

/** Text direction for a locale; unknown tags are ltr. */
export function localeDir(locale: string | null | undefined): Dir {
  const l = toLocale(locale);
  return l && RTL_LOCALES.includes(l) ? "rtl" : "ltr";
}

/** `{ lang, dir }` props for an `<html>` or wrapper element. */
export function htmlLangProps(locale: string | null | undefined): { lang: string; dir: Dir } {
  return { lang: intlTag(toLocale(locale) ?? DEFAULT_LOCALE), dir: localeDir(locale) };
}

export type TVars = Record<string, string | number>;

/** Interpolate `{name}` placeholders. Unknown placeholders are left as-is. */
export function interpolate(template: string, vars?: TVars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
}

/** Parse an Accept-Language header into the best supported locale (q-weighted). */
export function localeFromAcceptLanguage(header: string | null | undefined): Locale | null {
  if (!header) return null;
  const ranked = header
    .split(",")
    .map((part, i) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      const weight = q ? Number(q.slice(2)) : 1;
      return { tag, weight: Number.isFinite(weight) ? weight : 0, i };
    })
    .filter((r) => r.tag && r.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.i - b.i);
  for (const r of ranked) {
    const l = toLocale(r.tag);
    if (l) return l;
  }
  return null;
}

export interface ResolveLocaleInput {
  /** organizations.settings.locale */
  orgLocale?: string | null;
  /** kh_locale cookie value */
  cookieLocale?: string | null;
  /** Accept-Language header */
  acceptLanguage?: string | null;
}

/** App detection order: org setting → cookie → Accept-Language → en. */
export function resolveLocale(input: ResolveLocaleInput): Locale {
  return (
    toLocale(input.orgLocale) ??
    toLocale(input.cookieLocale) ??
    localeFromAcceptLanguage(input.acceptLanguage) ??
    DEFAULT_LOCALE
  );
}

export interface ResolvePublicLocaleInput {
  /** `?lang=` query parameter — an explicit choice for this view. */
  lang?: string | null;
  /** kh_locale cookie — the visitor's earlier explicit choice (language switcher). */
  cookieLocale?: string | null;
  /** crm_contacts.language of the recipient, when the page is addressed to one. */
  contactLanguage?: string | null;
  /** organizations.settings.locale — the business's default. */
  orgLocale?: string | null;
  acceptLanguage?: string | null;
}

/**
 * Customer-facing detection order:
 * `?lang=` → (switcher cookie) → contact's saved language → org default → Accept-Language → en.
 *
 * The cookie is only ever written by an explicit pick, so it ranks with `?lang=`.
 */
export function resolvePublicLocale(input: ResolvePublicLocaleInput): Locale {
  return (
    toLocale(input.lang) ??
    toLocale(input.cookieLocale) ??
    toLocale(input.contactLanguage) ??
    toLocale(input.orgLocale) ??
    localeFromAcceptLanguage(input.acceptLanguage) ??
    DEFAULT_LOCALE
  );
}

/** Locale for a message we send (email/SMS/PDF): recipient language → org default → en. */
export function resolveRecipientLocale(contactLanguage?: string | null, orgLocale?: string | null): Locale {
  return toLocale(contactLanguage) ?? toLocale(orgLocale) ?? DEFAULT_LOCALE;
}

const INTL_TAGS: Record<Locale, string> = {
  en: "en-US",
  es: "es-ES",
  hi: "hi-IN",
  fr: "fr-FR",
  de: "de-DE",
  pt: "pt-BR",
  // ar-AE: Gregorian calendar + Western digits by default, so amounts and dates stay unambiguous.
  ar: "ar-AE",
  id: "id-ID",
  ja: "ja-JP",
  zh: "zh-CN",
};

/** Intl tag to use for formatting under a UI locale (region-aware defaults). */
export function intlTag(locale: Locale | string): string {
  return isLocale(locale) ? INTL_TAGS[locale] : locale;
}

export type PluralCategory = Intl.LDMLPluralRule;

/** CLDR plural category of `count` in `locale` ("one", "few", "other"…). */
export function pluralCategory(locale: Locale | string, count: number): PluralCategory {
  try {
    return new Intl.PluralRules(intlTag(locale)).select(count);
  } catch {
    return count === 1 ? "one" : "other";
  }
}
