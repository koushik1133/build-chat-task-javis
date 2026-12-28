import type { Metadata } from "next";
import { headers } from "next/headers";
import { Lock } from "lucide-react";
import { brandingToCssVars, resolvePublicBranding } from "@/lib/branding";
import { PublicBrandHeader } from "@/components/branding/public-brand-header";
import { namedBranding } from "@/components/branding/named-branding";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getLayoutI18n } from "@/lib/i18n/document";
import { resolveOrgBySlug } from "@/lib/calendar/booking";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getLayoutI18n();
  return { title: t("public.chrome.joinTitle"), robots: { index: false, follow: false } };
}

/** Public membership sign-up pages: no app shell, no auth — branded per org (resolved from /join/<slug>). */
export default async function JoinLayout({ children }: { children: React.ReactNode }) {
  const pathname = (await headers()).get("x-pathname");
  const slug = pathname?.split("/")[2];
  const org = slug ? await resolveOrgBySlug(slug).catch(() => null) : null;
  const branding = namedBranding(await resolvePublicBranding(pathname), org?.name);
  const vars = brandingToCssVars(branding) as React.CSSProperties;
  const i18n = await getLayoutI18n();
  const { t } = i18n;
  return (
    <PublicI18n i18n={i18n} style={vars} className="flex min-h-dvh flex-col bg-background text-foreground">
      {branding.favicon_url && <link rel="icon" href={branding.favicon_url} />}
      <PublicBrandHeader branding={branding} subtitle={t("public.chrome.membership")} />
      <main id="main" className="flex-1">
        {children}
      </main>
      <footer className="border-t border-border">
        <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-4 text-xs text-muted-foreground sm:px-6">
          <p className="inline-flex items-center gap-1.5">
            <Lock className="h-3.5 w-3.5" aria-hidden /> {t("public.chrome.secureSignup")}
          </p>
          <p className="min-w-0 break-words">{branding.brand_name}</p>
        </div>
      </footer>
    </PublicI18n>
  );
}
