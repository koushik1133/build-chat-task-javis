import type { Metadata } from "next";
import { KERNELHUB_NAME } from "@/lib/brand";
import { resolveShareToken } from "@/lib/share-tokens";
import { getPublicT } from "@/lib/i18n/public-server";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { CrewApp } from "./crew-app";
import { CrewJobs } from "./crew-jobs";
import { CrewExpenses } from "@/components/spend/crew-expenses";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ lang?: string | string[] }>;
};

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const { t } = await getPublicT({ lang: (await searchParams).lang });
  return { title: `${t("public.crew.title")} · ${KERNELHUB_NAME}` };
}

/**
 * Crew mode for field staff (share token, no account). Resolves the locale on
 * the server — `?lang=` → cookie → org default → Accept-Language — and hands
 * the catalog to the client app.
 */
export default async function CrewPage({ params, searchParams }: Props) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const row = await resolveShareToken("crew", token).catch(() => null);
  const i18n = await getPublicT({ lang: sp.lang, dataId: row?.user_id ?? null });
  return (
    <PublicI18n i18n={i18n}>
      <CrewApp token={token} />
      <CrewJobs token={token} />
      <CrewExpenses token={token} />
    </PublicI18n>
  );
}
