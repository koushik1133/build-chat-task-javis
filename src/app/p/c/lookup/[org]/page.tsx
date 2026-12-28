import type { Metadata } from "next";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getPublicT } from "@/lib/i18n/public-server";
import { publicOrgDataId } from "@/lib/billing/public-locale";
import { LookupClient } from "./lookup-client";

interface Props {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ lang?: string | string[] }>;
}

async function i18nFor({ params, searchParams }: Props) {
  const [{ org }, sp] = await Promise.all([params, searchParams]);
  // No recipient yet (they type their email here): `?lang=` → cookie → org default → browser.
  const dataId = await publicOrgDataId(org);
  return { org, i18n: await getPublicT({ lang: sp.lang, dataId }) };
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { i18n } = await i18nFor(props);
  return { title: i18n.t("public.lookup.title") };
}

export default async function PortalLookupPage(props: Props) {
  const { org, i18n } = await i18nFor(props);
  return (
    <PublicI18n i18n={i18n}>
      <LookupClient org={org} />
    </PublicI18n>
  );
}
