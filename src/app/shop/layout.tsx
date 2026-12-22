import type { Metadata } from "next";
import { headers } from "next/headers";
import { Lock } from "lucide-react";
import { brandingToCssVars, DEFAULT_BRANDING, resolvePublicBranding } from "@/lib/branding";
import { resolveStorefrontBySlug } from "@/lib/storefront/settings";
import { PublicBrandHeader } from "@/components/branding/public-brand-header";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getLayoutI18n } from "@/lib/i18n/document";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getLayoutI18n();
  return { title: t("public.chrome.shopTitle"), robots: { index: true, follow: true } };
}

/** Public storefront pages: no app shell, no auth — branded per org (resolved from /shop/<slug>). */
export default async function ShopLayout({ children }: { children: React.ReactNode }) {
  const pathname = (await headers()).get("x-pathname");
  let branding = await resolvePublicBranding(pathname);
  // A shop with no branding of its own carries the business name, not ours.
  if (branding.brand_name === DEFAULT_BRANDING.brand_name) {
    const slug = pathname?.match(/^\/shop\/([^/]+)/)?.[1];
    const shop = slug ? await resolveStorefrontBySlug(slug).catch(() => null) : null;
    if (shop) branding = { ...branding, brand_name: shop.orgName };
  }
  const vars = brandingToCssVars(branding) as React.CSSProperties;
  const i18n = await getLayoutI18n();
  const { t } = i18n;
  return (
    <PublicI18n i18n={i18n} style={vars} className="flex min-h-dvh flex-col bg-background text-foreground">
      {branding.favicon_url && <link rel="icon" href={branding.favicon_url} />}
      <PublicBrandHeader branding={branding} subtitle={t("public.chrome.shopTitle")} wide />
      <main id="main" className="flex-1">
        {children}
      </main>
      <footer className="border-t border-border">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-4 text-xs text-muted-foreground sm:px-6">
          <p className="inline-flex items-center gap-1.5">
            <Lock className="h-3.5 w-3.5" aria-hidden /> {t("public.chrome.secureCheckout")}
          </p>
          <p className="min-w-0 break-words">
            {branding.brand_name}
            {branding.support_email && (
              <>
                {" · "}
                <a href={`mailto:${branding.support_email}`} className="rounded underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {branding.support_email}
                </a>
              </>
            )}
          </p>
        </div>
      </footer>
    </PublicI18n>
  );
}
