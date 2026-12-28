import type { Metadata } from "next";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getPublicDocI18n } from "@/lib/billing/public-locale";
import { PlanClient } from "./plan-client";

interface Props {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ lang?: string | string[]; outcome?: string | string[] }>;
}

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const i18n = await getPublicDocI18n("plan", token, sp.lang);
  return { title: i18n.t("public.plan.title") };
}

/** Plan checkout / provider return page, in the workspace's language (or `?lang=` / the browser's). */
export default async function PlanCheckoutPage({ params, searchParams }: Props) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const i18n = await getPublicDocI18n("plan", token, sp.lang);
  return (
    <PublicI18n i18n={i18n}>
      <PlanClient token={token} returned={first(sp.outcome)} />
    </PublicI18n>
  );
}
