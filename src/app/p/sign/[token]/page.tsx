import type { Metadata } from "next";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getPublicDocI18n } from "@/lib/billing/public-locale";
import { SignClient } from "./sign-client";

interface Props {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ lang?: string | string[] }>;
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const i18n = await getPublicDocI18n("sign", token, sp.lang);
  return { title: i18n.t("public.sign.title") };
}

/** Public e-sign page, in the signer's language (their CRM contact, else the document's contact, else the org default). */
export default async function PublicSignPage({ params, searchParams }: Props) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const i18n = await getPublicDocI18n("sign", token, sp.lang);
  return (
    <PublicI18n i18n={i18n}>
      <SignClient token={token} />
    </PublicI18n>
  );
}
