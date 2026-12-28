import type { Metadata } from "next";
import { cache } from "react";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { hashCancelToken } from "@/lib/calendar/booking";
import { queryOne } from "@/lib/dsql";
import { getPublicT } from "@/lib/i18n/public-server";
import { classCancelPreview } from "@/lib/scheduling/class-payments";
import { classSeatByToken } from "@/lib/scheduling/classes";
import { CancelBookingCard } from "./cancel-card";

type Props = {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ lang?: string | string[]; kind?: string | string[] }>;
};

const firstParam = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Locale from the booking's org and (when linked) its contact's saved language. Read-only: nothing is cancelled here. */
const cancelI18n = cache(async (token: string, lang: string | undefined) => {
  const booking =
    token && token.length <= 128
      ? await queryOne<{ user_id: string; contact_id: string | null }>(
          `SELECT user_id, contact_id FROM bookings WHERE cancel_token_hash = $1`,
          [hashCancelToken(token)]
        ).catch(() => null)
      : null;
  return getPublicT({ lang, dataId: booking?.user_id ?? null, contactId: booking?.contact_id ?? null });
});

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const i18n = await cancelI18n(token, firstParam(sp.lang));
  return { title: i18n.t("public.booking.cancel.metaTitle"), robots: { index: false, follow: false } };
}

export default async function CancelBookingPage({ params, searchParams }: Props) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const i18n = await cancelI18n(token, firstParam(sp.lang));
  // A class place paid online: say what happens to the money before they press the button.
  const isClass = firstParam(sp.kind) === "class";
  const money = isClass ? await classCancelPreview(token).catch(() => null) : null;
  const what = isClass ? await classSeatByToken(token, i18n).catch(() => null) : null;
  return (
    <PublicI18n i18n={i18n}>
      <CancelBookingCard token={token} what={what} money={money ? { amountMinor: money.paid_minor, currency: money.currency, refunded: money.refunded } : null} />
    </PublicI18n>
  );
}
