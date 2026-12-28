import type { Metadata } from "next";
import { cache } from "react";
import { queryOne } from "@/lib/dsql";
import { surveyTokenHash, verifySurveyToken } from "@/lib/engagement/surveys";
import { getPublicT } from "@/lib/i18n/public-server";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { SurveyForm } from "@/components/engage/survey-form";

type Props = { params: Promise<{ token: string }>; searchParams: Promise<{ lang?: string }> };

/** Org + contact behind a survey link, only to pick the recipient's language. Null for any bad token. */
const recipientFor = cache(async (token: string): Promise<{ dataId: string; contactId: string | null } | null> => {
  const requestId = verifySurveyToken(token);
  if (!requestId) return null;
  const r = await queryOne<{ user_id: string; contact_id: string | null; token_hash: string }>(
    `SELECT user_id, contact_id, token_hash FROM survey_requests WHERE id = $1`,
    [requestId]
  ).catch(() => null);
  return r && r.token_hash === surveyTokenHash(token) ? { dataId: r.user_id, contactId: r.contact_id } : null;
});

async function i18nFor(token: string, lang: string | undefined) {
  const recipient = await recipientFor(token);
  return getPublicT({ lang, dataId: recipient?.dataId, contactId: recipient?.contactId });
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const { t } = await i18nFor(token, sp.lang);
  return { title: t("public.survey.metaTitle"), robots: { index: false, follow: false } };
}

/** Public survey, shown in the recipient's language (?lang= → switcher → contact → org → browser). */
export default async function SurveyPage({ params, searchParams }: Props) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const i18n = await i18nFor(token, sp.lang);
  return (
    <PublicI18n i18n={i18n}>
      <SurveyForm token={token} />
    </PublicI18n>
  );
}
