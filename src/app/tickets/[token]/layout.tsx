import type { Metadata } from "next";
import { DEFAULT_BRANDING, getCustomerBranding } from "@/lib/branding";
import { resolveShareToken } from "@/lib/share-tokens";
import { EventsPublicShell } from "@/components/events/public-shell";
import { getLayoutI18n } from "@/lib/i18n/document";

export const dynamic = "force-dynamic";
export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getLayoutI18n();
  return { title: t("public.tickets.metaTitle"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}

/** Ticket holder pages (share token, no account), branded for the issuing org. */
export default async function TicketLayout({ children, params }: { children: React.ReactNode; params: Promise<{ token: string }> }) {
  const { token } = await params;
  const row = (await resolveShareToken("ticket", token).catch(() => null)) ?? (await resolveShareToken("ticket_order", token).catch(() => null));
  const branding = row ? await getCustomerBranding(row.user_id) : DEFAULT_BRANDING;
  const i18n = await getLayoutI18n(row?.user_id);
  return <EventsPublicShell branding={branding} i18n={i18n} subtitle={i18n.t("public.events.tickets")}>{children}</EventsPublicShell>;
}
