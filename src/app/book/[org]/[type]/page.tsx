import type { Metadata } from "next";
import { cache } from "react";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { resolveOrgBySlug } from "@/lib/calendar/booking";
import { getPublicT } from "@/lib/i18n/public-server";
import { BookingClient } from "./booking-client";

type Props = {
  params: Promise<{ org: string; type: string }>;
  searchParams: Promise<{ lang?: string | string[] }>;
};

/** Locale for the org's booking page (`?lang=` → cookie → org default → Accept-Language). Shared by metadata + page. */
const bookingI18n = cache(async (orgSlug: string, lang: string | undefined) => {
  const org = await resolveOrgBySlug(orgSlug).catch(() => null);
  return getPublicT({ lang, dataId: org?.dataId ?? null });
});

const firstParam = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ org }, sp] = await Promise.all([params, searchParams]);
  const i18n = await bookingI18n(org, firstParam(sp.lang));
  return { title: i18n.t("public.booking.metaTitle") };
}

export default async function PublicBookingPage({ params, searchParams }: Props) {
  const [{ org }, sp] = await Promise.all([params, searchParams]);
  const i18n = await bookingI18n(org, firstParam(sp.lang));
  return (
    <PublicI18n i18n={i18n}>
      <BookingClient />
    </PublicI18n>
  );
}
