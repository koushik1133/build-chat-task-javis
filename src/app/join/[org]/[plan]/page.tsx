import type { Metadata } from "next";
import { cache } from "react";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { namedBranding } from "@/components/branding/named-branding";
import { getBranding } from "@/lib/branding";
import { resolveOrgBySlug } from "@/lib/memberships/plans";
import { getPublicT } from "@/lib/i18n/public-server";
import { JoinClient } from "./join-client";

type Props = {
  params: Promise<{ org: string; plan: string }>;
  searchParams: Promise<{ lang?: string | string[] }>;
};

const firstParam = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Locale for the org's membership sign-up (`?lang=` → cookie → org default → Accept-Language). */
const joinI18n = cache(async (orgSlug: string, lang: string | undefined) => {
  const org = await resolveOrgBySlug(orgSlug).catch(() => null);
  return getPublicT({ lang, dataId: org?.dataId ?? null });
});

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ org }, sp] = await Promise.all([params, searchParams]);
  const i18n = await joinI18n(org, firstParam(sp.lang));
  return { title: i18n.t("public.join.metaTitle"), robots: { index: false, follow: false } };
}

export default async function JoinPage({ params, searchParams }: Props) {
  const [{ org }, sp] = await Promise.all([params, searchParams]);
  const i18n = await joinI18n(org, firstParam(sp.lang));
  const business = await resolveOrgBySlug(org).catch(() => null);
  const businessName = business ? namedBranding(await getBranding(business.dataId), business.name).brand_name : null;
  return (
    <PublicI18n i18n={i18n}>
      <JoinClient businessName={businessName} />
    </PublicI18n>
  );
}
