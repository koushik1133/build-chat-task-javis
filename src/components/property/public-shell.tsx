import { Lock } from "lucide-react";
import { PublicBrandHeader } from "@/components/branding/public-brand-header";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { brandingToCssVars, type Branding } from "@/lib/branding";
import type { I18nBundle } from "@/lib/i18n/public";

/** Branded frame of the public property pages (/homes, /stay). Server component, no client JS. */
export function PropertyPublicShell({ branding, i18n, subtitle, children }: { branding: Branding; i18n: I18nBundle; subtitle: string; children: React.ReactNode }) {
  return (
    <PublicI18n i18n={i18n} style={brandingToCssVars(branding) as React.CSSProperties} className="flex min-h-dvh flex-col bg-background text-foreground">
      {branding.favicon_url && <link rel="icon" href={branding.favicon_url} />}
      <PublicBrandHeader branding={branding} subtitle={subtitle} wide />
      <main id="main" className="flex-1">{children}</main>
      <footer className="border-t border-border">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-4 text-xs text-muted-foreground sm:px-6">
          <p className="inline-flex items-center gap-1.5"><Lock className="h-3.5 w-3.5" aria-hidden /> {i18n.t("public.chrome.secureCheckout")}</p>
          <p className="min-w-0 break-words">{branding.brand_name}</p>
        </div>
      </footer>
    </PublicI18n>
  );
}

export function PropertyNotFound({ title, text }: { title: string; text: string }) {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center px-4 py-16 text-center">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{text}</p>
    </div>
  );
}
