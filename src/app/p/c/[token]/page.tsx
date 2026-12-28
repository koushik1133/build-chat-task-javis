import type { Metadata } from "next";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { PortalApp } from "@/components/portal/portal-app";
import { getPublicT } from "@/lib/i18n/public-server";
import { resolveShareToken } from "@/lib/share-tokens";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const sp = await searchParams;
  const i18n = await getPublicT({ lang: sp.lang });
  return { title: i18n.t("public.portal.metaTitle"), robots: { index: false, follow: false } };
}

/**
 * Customer portal. The locale follows the contact the link was issued to
 * (`?lang=` → language switcher cookie → contact's saved language → org default
 * → browser); the portal itself is a client app that loads its data from
 * /api/p/portal/[token].
 */
export default async function ClientPortalPage({ params, searchParams }: Props) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const share = await resolveShareToken("portal", token).catch(() => null);
  const i18n = await getPublicT({ lang: sp.lang, dataId: share?.user_id ?? null, contactId: share?.entity_id ?? null });
  return (
    <PublicI18n i18n={i18n}>
      <PortalApp token={token} />
    </PublicI18n>
  );
}
