import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { LanguageSwitcher } from "@/components/i18n/language-switcher";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getLayoutI18n } from "@/lib/i18n/document";
import { KERNELHUB_NAME } from "@/lib/brand";
import { brandingToCssVars, resolvePublicBranding } from "@/lib/branding";

export async function generateMetadata(): Promise<Metadata> {
  const title = (await getLayoutI18n()).t("public.chrome.crewTitle");
  return {
    title: `${title} · ${KERNELHUB_NAME}`,
    robots: { index: false, follow: false },
    manifest: "/manifest.webmanifest",
    appleWebApp: { capable: true, statusBarStyle: "default", title },
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#f97316",
};

/**
 * Token-scoped crew mode: no app shell, no auth, mobile-first. Picks up the
 * org's brand colours through the same CSS variables as the other public surfaces.
 */
export default async function CrewLayout({ children }: { children: React.ReactNode }) {
  const pathname = (await headers()).get("x-pathname");
  const branding = await resolvePublicBranding(pathname);
  const vars = brandingToCssVars(branding) as React.CSSProperties;
  const i18n = await getLayoutI18n();

  return (
    <PublicI18n as="main" i18n={i18n} style={vars} className="min-h-dvh bg-background text-foreground [padding-bottom:env(safe-area-inset-bottom)]">
      {branding.favicon_url && <link rel="icon" href={branding.favicon_url} />}
      <div className="mx-auto flex w-full max-w-xl justify-end px-4 pt-3">
        <LanguageSwitcher />
      </div>
      {children}
    </PublicI18n>
  );
}
