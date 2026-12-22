import type { Metadata } from "next";
import { brandingToCssVars, DEFAULT_BRANDING, getCustomerBranding } from "@/lib/branding";
import { resolveShareToken } from "@/lib/share-tokens";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getLayoutI18n } from "@/lib/i18n/document";

export const dynamic = "force-dynamic";
export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getLayoutI18n();
  return { title: t("public.kitchen.title"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}

/** Kitchen screen (link token, optional PIN): the full width of the display, no site chrome. */
export default async function KitchenLayout({ children, params }: { children: React.ReactNode; params: Promise<{ token: string }> }) {
  const { token } = await params;
  const row = await resolveShareToken("kitchen", token).catch(() => null);
  const branding = row ? await getCustomerBranding(row.user_id) : DEFAULT_BRANDING;
  const i18n = await getLayoutI18n(row?.user_id);
  return (
    <PublicI18n i18n={i18n} style={brandingToCssVars(branding) as React.CSSProperties} className="flex min-h-dvh flex-col bg-background text-foreground">
      <main id="main" className="flex-1">{children}</main>
    </PublicI18n>
  );
}
