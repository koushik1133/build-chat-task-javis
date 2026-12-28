import type { Metadata } from "next";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getPublicDocI18n } from "@/lib/billing/public-locale";
import { InstalmentsClient } from "./instalments-client";

interface Props {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ lang?: string | string[]; outcome?: string | string[]; setup?: string | string[] }>;
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const i18n = await getPublicDocI18n("payment_plan", token, sp.lang);
  return { title: i18n.t("public.instalments.title") };
}

export default async function Page({ params, searchParams }: Props) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const i18n = await getPublicDocI18n("payment_plan", token, sp.lang);
  return (
    <PublicI18n i18n={i18n}>
      <InstalmentsClient token={token} setup={(Array.isArray(sp.setup) ? sp.setup[0] : sp.setup) ?? null} />
    </PublicI18n>
  );
}
