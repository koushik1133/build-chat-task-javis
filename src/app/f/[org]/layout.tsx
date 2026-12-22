import { brandingToCssVars, DEFAULT_BRANDING, getCustomerBranding } from "@/lib/branding";
import { resolveOrgBySlug } from "@/lib/calendar/booking";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getLayoutI18n } from "@/lib/i18n/document";

/** Public forms: no app shell, branded per workspace. The page draws its own header so an embedded form can leave it out. */
export default async function FormsLayout({ children, params }: { children: React.ReactNode; params: Promise<{ org: string }> }) {
  const { org } = await params;
  const o = await resolveOrgBySlug(String(org).slice(0, 80)).catch(() => null);
  const branding = o ? await getCustomerBranding(o.dataId).catch(() => DEFAULT_BRANDING) : DEFAULT_BRANDING;
  const i18n = await getLayoutI18n(o?.dataId);
  return (
    <PublicI18n i18n={i18n} style={brandingToCssVars(branding) as React.CSSProperties} className="min-h-dvh bg-background text-foreground">
      {branding.favicon_url && <link rel="icon" href={branding.favicon_url} />}
      {children}
    </PublicI18n>
  );
}
