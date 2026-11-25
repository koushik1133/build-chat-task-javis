import type { Metadata } from "next";
import { DEFAULT_BRANDING, getBranding } from "@/lib/branding";
import { resolveShareToken } from "@/lib/share-tokens";
import { EventsPublicShell } from "@/components/events/public-shell";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Door check-in", robots: { index: false, follow: false }, referrer: "no-referrer" };

/** Door-staff scanner (check-in share token, no account). */
export default async function CheckinLayout({ children, params }: { children: React.ReactNode; params: Promise<{ token: string }> }) {
  const { token } = await params;
  const row = await resolveShareToken("checkin", token).catch(() => null);
  const branding = row ? await getBranding(row.user_id) : DEFAULT_BRANDING;
  return <EventsPublicShell branding={branding} subtitle="Door check-in">{children}</EventsPublicShell>;
}
