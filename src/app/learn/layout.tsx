import type { Metadata } from "next";
import { headers } from "next/headers";
import { GraduationCap } from "lucide-react";
import { brandingToCssVars, resolvePublicBranding } from "@/lib/branding";
import { PublicBrandHeader } from "@/components/branding/public-brand-header";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getLayoutI18n } from "@/lib/i18n/document";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getLayoutI18n();
  return { title: t("public.learn.title") };
}

/** Public course catalog, landing pages and certificate verification: no app shell, no auth — branded per org. */
export default async function LearnLayout({ children }: { children: React.ReactNode }) {
  const pathname = (await headers()).get("x-pathname");
  const branding = await resolvePublicBranding(pathname);
  const vars = brandingToCssVars(branding) as React.CSSProperties;
  const i18n = await getLayoutI18n();
  const { t } = i18n;
  return (
    <PublicI18n i18n={i18n} style={vars} className="flex min-h-dvh flex-col bg-background text-foreground">
      {branding.favicon_url && <link rel="icon" href={branding.favicon_url} />}
      <PublicBrandHeader branding={branding} subtitle={t("public.learn.title")} />
      <main id="main" className="flex-1">
        {children}
      </main>
      <footer className="border-t border-border">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-4 text-xs text-muted-foreground sm:px-6">
          <p className="inline-flex items-center gap-1.5"><GraduationCap className="h-3.5 w-3.5" aria-hidden /> {t("public.learn.onlineLearning")}</p>
          <p className="min-w-0 break-words">{branding.brand_name}</p>
        </div>
      </footer>
    </PublicI18n>
  );
}
