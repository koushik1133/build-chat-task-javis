import type { Metadata } from "next";
import { headers } from "next/headers";
import { brandingToCssVars, resolvePublicBranding } from "@/lib/branding";
import { PublicBrandHeader } from "@/components/branding/public-brand-header";
import { namedBranding } from "@/components/branding/named-branding";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getLayoutI18n } from "@/lib/i18n/document";
import { resolveOrgBySlug } from "@/lib/calendar/booking";

/** Public booking pages: no app shell, just a centred column — branded per org. */
export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getLayoutI18n();
  return { title: t("public.chrome.bookTitle") };
}

export default async function BookLayout({ children }: { children: React.ReactNode }) {
  const pathname = (await headers()).get("x-pathname");
  const slug = pathname?.split("/")[2];
  const org = slug ? await resolveOrgBySlug(slug).catch(() => null) : null;
  const branding = namedBranding(await resolvePublicBranding(pathname), org?.name);
  const vars = brandingToCssVars(branding) as React.CSSProperties;
  const i18n = await getLayoutI18n();

  return (
    <PublicI18n i18n={i18n} style={vars} className="min-h-screen bg-background text-foreground">
      {branding.favicon_url && <link rel="icon" href={branding.favicon_url} />}
      <PublicBrandHeader branding={branding} subtitle={i18n.t("public.chrome.bookTitle")} />
      {children}
    </PublicI18n>
  );
}
