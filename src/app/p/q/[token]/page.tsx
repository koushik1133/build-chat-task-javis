import type { Metadata } from "next";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getPublicDocI18n } from "@/lib/billing/public-locale";
import { QuoteClient } from "./quote-client";

interface Props {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ lang?: string | string[] }>;
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const i18n = await getPublicDocI18n("quote", token, sp.lang);
  return { title: i18n.t("public.quote.title") };
}

/** Public quote: the language follows the quote's contact (or `?lang=`), then the org default. */
export default async function PublicQuotePage({ params, searchParams }: Props) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const i18n = await getPublicDocI18n("quote", token, sp.lang);
  return (
    <PublicI18n i18n={i18n}>
      <QuoteClient token={token} />
    </PublicI18n>
  );
}
