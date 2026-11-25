/**
 * Document-level locale (server only): what the root layout puts on `<html lang dir>`.
 *
 * Order: `?lang=` (forwarded by middleware as `x-search`) → kh_locale cookie →
 * org default of the public page being viewed (from `x-pathname`) →
 * Accept-Language → en. Signed-in app pages additionally set lang/dir on the
 * (app) layout wrapper from the org setting, which wins for the app shell.
 */
import { headers } from "next/headers";
import { resolvePublicDataId } from "@/lib/branding";
import { getOrgSettings } from "@/lib/org-settings";
import { htmlLangProps, type Dir, type Locale } from "./core";
import { getPublicLocale } from "./public-server";
import { getI18n, type I18nBundle } from "./public";

const PUBLIC_PREFIXES = ["/p/", "/book/", "/help/", "/shop/", "/join/", "/track/", "/s/", "/u/", "/m/", "/reviews/", "/invite/", "/learn/", "/give/", "/events/", "/tickets/", "/checkin/", "/careers/"];

async function currentPath(): Promise<string | null> {
  try {
    return (await headers()).get("x-pathname");
  } catch {
    return null;
  }
}

export function isPublicPath(pathname: string | null | undefined): boolean {
  return Boolean(pathname && PUBLIC_PREFIXES.some((p) => pathname.startsWith(p)));
}

/** Locale for the current document. */
export async function getDocumentLocale(): Promise<Locale> {
  const path = await currentPath();
  const dataId = isPublicPath(path) ? await resolvePublicDataId(path).catch(() => null) : null;
  return getPublicLocale({ dataId });
}

/** `{ lang, dir }` for `<html>` in the root layout. */
export async function getDocumentLangProps(): Promise<{ lang: string; dir: Dir }> {
  return htmlLangProps(await getDocumentLocale());
}

/**
 * Bundle for a public route-group layout: resolves the org from the URL (or
 * takes `dataId` when the layout already knows it) and the visitor's locale.
 */
export async function getLayoutI18n(dataId?: string | null): Promise<I18nBundle> {
  const id = dataId === undefined ? await resolvePublicDataId(await currentPath()).catch(() => null) : dataId;
  const [locale, settings] = await Promise.all([
    getPublicLocale({ dataId: id }),
    id ? getOrgSettings(id).catch(() => null) : null,
  ]);
  return getI18n(locale, { scope: "public", currency: settings?.currency, timezone: settings?.timezone });
}
