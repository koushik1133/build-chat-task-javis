import { brandingToCssVars, DEFAULT_BRANDING, getBranding } from "@/lib/branding";
import { resolveOrgBySlug } from "@/lib/calendar/booking";
import { PublicBrandHeader } from "@/components/branding/public-brand-header";
import { namedBranding } from "@/components/branding/named-branding";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getLayoutI18n } from "@/lib/i18n/document";

/** Public careers pages: no app shell, branded per workspace (resolved from the org slug in the URL). */
export default async function CareersLayout({ children, params }: { children: React.ReactNode; params: Promise<{ org: string }> }) {
  const { org } = await params;
  const o = await resolveOrgBySlug(String(org).slice(0, 80)).catch(() => null);
  const branding = namedBranding(o ? await getBranding(o.dataId).catch(() => DEFAULT_BRANDING) : DEFAULT_BRANDING, o?.name);
  const vars = brandingToCssVars(branding) as React.CSSProperties;
  const i18n = await getLayoutI18n(o?.dataId);
  return (
    <PublicI18n i18n={i18n} style={vars} className="min-h-screen bg-background text-foreground">
      {branding.favicon_url && <link rel="icon" href={branding.favicon_url} />}
      <PublicBrandHeader branding={branding} subtitle={i18n.t("public.careers.title")} />
      {children}
    </PublicI18n>
  );
}
