import type { Metadata } from "next";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { KERNELHUB_NAME } from "@/lib/brand";
import { getPublicT } from "@/lib/i18n/public-server";
import { resolveKiosk } from "@/lib/timeclock/kiosks";
import { KioskApp } from "./kiosk-app";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ token: string }>; searchParams: Promise<{ lang?: string | string[] }> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const { t } = await getPublicT({ lang: (await searchParams).lang });
  return { title: `${t("public.clock.title")} · ${KERNELHUB_NAME}`, referrer: "no-referrer" };
}

/** Shared clock-in screen: the link is the device, the PIN is the person. */
export default async function KioskPage({ params, searchParams }: Props) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const kiosk = await resolveKiosk(token).catch(() => null);
  const i18n = await getPublicT({ lang: sp.lang, dataId: kiosk?.user_id ?? null });
  return (
    <PublicI18n i18n={i18n}>
      <KioskApp token={token} />
    </PublicI18n>
  );
}
