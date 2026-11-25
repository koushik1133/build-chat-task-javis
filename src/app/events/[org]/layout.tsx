import type { Metadata } from "next";
import { DEFAULT_BRANDING, getBranding } from "@/lib/branding";
import { resolveOrgBySlug } from "@/lib/ticketing/store";
import { EventsPublicShell } from "@/components/events/public-shell";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Events" };

/**
 * Public event pages for one organisation: branded per org, no auth. Unknown
 * org slugs fall back to default branding here and the page itself calls
 * notFound(), so `[org]/not-found.tsx` renders inside the shell.
 */
export default async function EventsOrgLayout({ children, params }: { children: React.ReactNode; params: Promise<{ org: string }> }) {
  const { org } = await params;
  const o = await resolveOrgBySlug(org).catch(() => null);
  const branding = o ? await getBranding(o.dataId) : DEFAULT_BRANDING;
  return (
    <EventsPublicShell branding={branding} subtitle="Events" wide>
      {children}
    </EventsPublicShell>
  );
}
