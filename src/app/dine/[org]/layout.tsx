import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getBranding } from "@/lib/branding";
import { resolveOrgBySlug } from "@/lib/memberships/plans";
import { brandingToCssVars, DEFAULT_BRANDING } from "@/lib/branding";
import { PublicBrandHeader } from "@/components/branding/public-brand-header";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getLayoutI18n } from "@/lib/i18n/document";

export const dynamic = "force-dynamic";
// Links under /dine carry tokens: never send them on as a referrer.
export const metadata: Metadata = { referrer: "no-referrer" };

/** Public restaurant pages (reservations, table ordering): no account, branded per workspace. */
export default async function DineLayout({ children, params }: { children: React.ReactNode; params: Promise<{ org: string }> }) {
  const { org: slug } = await params;
  const org = await resolveOrgBySlug(slug);
  if (!org) notFound();
  const [branding, i18n] = await Promise.all([getBranding(org.dataId), getLayoutI18n(org.dataId)]);
  return (
    <PublicI18n i18n={i18n} style={brandingToCssVars(branding) as React.CSSProperties} className="flex min-h-dvh flex-col bg-background text-foreground">
      {branding.favicon_url && <link rel="icon" href={branding.favicon_url} />}
      {/* A business with no branding of its own shows its own name, not ours. */}
      <PublicBrandHeader branding={branding.brand_name === DEFAULT_BRANDING.brand_name ? { ...branding, brand_name: org.name } : branding} subtitle={i18n.t("public.dine.title")} />
      <main id="main" className="flex-1">
        {children}
      </main>
    </PublicI18n>
  );
}
