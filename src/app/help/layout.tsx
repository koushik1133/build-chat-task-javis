import type { Metadata } from "next";
import { headers } from "next/headers";
import { brandingToCssVars, resolvePublicBranding } from "@/lib/branding";
import { PublicBrandHeader } from "@/components/branding/public-brand-header";
import { namedBranding } from "@/components/branding/named-branding";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getLayoutI18n } from "@/lib/i18n/document";
import { resolveOrgBySlug } from "@/lib/calendar/booking";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getLayoutI18n();
  return { title: t("public.chrome.helpTitle"), robots: { index: true, follow: true } };
}

/**
 * Public help center: no app shell, no nav, no auth. Branded per org the same
 * way as src/app/p/layout.tsx (theme tokens come from the org's branding).
 */
export default async function HelpLayout({ children }: { children: React.ReactNode }) {
  const pathname = (await headers()).get("x-pathname");
  const slug = pathname?.split("/")[2];
  const org = slug ? await resolveOrgBySlug(slug).catch(() => null) : null;
  const branding = namedBranding(await resolvePublicBranding(pathname), org?.name);
  const vars = brandingToCssVars(branding) as React.CSSProperties;
  const i18n = await getLayoutI18n();
  const { t } = i18n;

  return (
    <PublicI18n i18n={i18n} style={vars} className="min-h-dvh bg-background text-foreground">
      {branding.favicon_url && <link rel="icon" href={branding.favicon_url} />}
      <a href="#help-main" className="sr-only focus:not-sr-only focus:absolute focus:start-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-card focus:px-3 focus:py-2 focus:text-sm focus:ring-2 focus:ring-ring">
        {t("public.chrome.skipToContent")}
      </a>
      <PublicBrandHeader branding={branding} subtitle={t("public.chrome.helpTitle")} />
      <main id="help-main">{children}</main>
    </PublicI18n>
  );
}
