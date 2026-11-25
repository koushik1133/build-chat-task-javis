import type { Metadata } from "next";
import { DEFAULT_BRANDING, getBranding } from "@/lib/branding";
import { resolveOrgBySlug } from "@/lib/ticketing/store";
import { EventsPublicShell } from "@/components/events/public-shell";
import { getLayoutI18n } from "@/lib/i18n/document";

export const dynamic = "force-dynamic";
export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getLayoutI18n();
  return { title: t("public.events.title") };
}

/**
 * Public event pages for one organisation: branded per org, no auth. Unknown
 * org slugs fall back to default branding here and the page itself calls
 * notFound(), so `[org]/not-found.tsx` renders inside the shell.
 */
export default async function EventsOrgLayout({ children, params }: { children: React.ReactNode; params: Promise<{ org: string }> }) {
  const { org } = await params;
  const o = await resolveOrgBySlug(org).catch(() => null);
  const branding = o ? await getBranding(o.dataId) : DEFAULT_BRANDING;
  const i18n = await getLayoutI18n(o?.dataId);
  return (
    <EventsPublicShell branding={branding} i18n={i18n} subtitle={i18n.t("public.events.title")} wide>
      {children}
    </EventsPublicShell>
  );
}
