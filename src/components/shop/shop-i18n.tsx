import { cache } from "react";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getOrgSettings } from "@/lib/org-settings";
import { getI18n, type I18nBundle } from "@/lib/i18n/public";
import { getPublicLocale } from "@/lib/i18n/public-server";
import { resolveStorefrontBySlug } from "@/lib/storefront/settings";

/** One storefront lookup per request (the `[org]` layout resolves it too). */
export const resolveShop = cache((slug: string) => resolveStorefrontBySlug(slug).catch(() => null));

/**
 * Locale bundle for a storefront page: `?lang=` → switcher cookie → the
 * buyer's saved language (when `contactId` is known) → the org default →
 * Accept-Language. Money defaults to the storefront's own currency.
 */
export async function getShopI18n(input: { dataId: string | null; currency?: string | null; lang?: string | string[]; contactId?: string | null }): Promise<I18nBundle> {
  const [locale, settings] = await Promise.all([
    getPublicLocale({ lang: input.lang, dataId: input.dataId, contactId: input.contactId }),
    input.dataId ? getOrgSettings(input.dataId).catch(() => null) : null,
  ]);
  return getI18n(locale, { scope: "public", currency: input.currency || settings?.currency, timezone: settings?.timezone });
}

/** Server wrapper for a storefront page: resolves the shop's locale and provides it to the client view. */
export async function ShopI18n({ org, lang, contactId, children }: { org: string; lang?: string | string[]; contactId?: string | null; children: React.ReactNode }) {
  const pub = await resolveShop(org);
  const i18n = await getShopI18n({ dataId: pub?.dataId ?? null, currency: pub?.storefront.currency, lang, contactId });
  return <PublicI18n i18n={i18n}>{children}</PublicI18n>;
}
