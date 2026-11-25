import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getLayoutI18n } from "@/lib/i18n/document";
import { guestView } from "@/lib/property/guest";
import { resolveOrg } from "@/lib/property/store";
import { GuestBooking } from "./guest-booking";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ org: string; token: string }> };

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getLayoutI18n();
  return { title: t("public.stay.yourBooking"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}

/** The guest's own booking, opened with the link they were given. */
export default async function GuestPage({ params }: Props) {
  const { org, token } = await params;
  const [o, found] = await Promise.all([resolveOrg(org).catch(() => null), guestView(token).catch(() => null)]);
  if (!o || !found || found.dataId !== o.dataId) notFound();
  return <GuestBooking token={token} initial={found.view} />;
}
