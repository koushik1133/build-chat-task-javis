import type { Metadata } from "next";
import { DEFAULT_BRANDING, getBranding } from "@/lib/branding";
import { resolveShareToken } from "@/lib/share-tokens";
import { EventsPublicShell } from "@/components/events/public-shell";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your tickets", robots: { index: false, follow: false }, referrer: "no-referrer" };

/** Ticket holder pages (share token, no account), branded for the issuing org. */
export default async function TicketLayout({ children, params }: { children: React.ReactNode; params: Promise<{ token: string }> }) {
  const { token } = await params;
  const row = (await resolveShareToken("ticket", token).catch(() => null)) ?? (await resolveShareToken("ticket_order", token).catch(() => null));
  const branding = row ? await getBranding(row.user_id) : DEFAULT_BRANDING;
  return <EventsPublicShell branding={branding} subtitle="Tickets">{children}</EventsPublicShell>;
}
