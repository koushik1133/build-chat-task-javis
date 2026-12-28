import type { Metadata } from "next";
import { cache } from "react";
import { resolveUnsubscribeRecipient } from "@/lib/marketing/campaigns";
import { verifyToken } from "@/lib/marketing/tracking";
import { getPublicT } from "@/lib/i18n/public-server";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { UnsubscribeCard } from "@/components/engage/unsubscribe-card";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ token: string }>; searchParams: Promise<{ lang?: string }> };

/** Org + contact behind an unsubscribe link, only to pick the recipient's language. Null for any bad token. */
const recipientFor = cache(async (token: string): Promise<{ dataId: string; contactId: string } | null> => {
  const payload = verifyToken(token);
  if (!payload) return null;
  if (payload.kind === "unsub_contact") return { dataId: payload.dataId, contactId: payload.contactId };
  if (payload.kind === "unsub") {
    const target = await resolveUnsubscribeRecipient(payload.recipientId).catch(() => null);
    return target ? { dataId: target.dataId, contactId: target.contactId } : null;
  }
  return null;
});

async function i18nFor(token: string, lang: string | undefined) {
  const recipient = await recipientFor(token);
  return getPublicT({ lang, dataId: recipient?.dataId, contactId: recipient?.contactId });
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const { t } = await i18nFor(token, sp.lang);
  return { title: t("public.unsubscribe.metaTitle"), robots: { index: false, follow: false } };
}

/** Public one-click unsubscribe, shown in the recipient's language (?lang= → switcher → contact → org → browser). */
export default async function UnsubscribePage({ params, searchParams }: Props) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const i18n = await i18nFor(token, sp.lang);
  return (
    <PublicI18n i18n={i18n}>
      <UnsubscribeCard token={token} />
    </PublicI18n>
  );
}
