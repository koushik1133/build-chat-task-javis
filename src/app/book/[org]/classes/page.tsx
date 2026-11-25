import type { Metadata } from "next";
import { cache } from "react";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { resolveOrgBySlug } from "@/lib/calendar/booking";
import { getPublicT } from "@/lib/i18n/public-server";
import { ClassesClient } from "./classes-client";

type Props = {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ lang?: string | string[]; claim?: string | string[]; confirm?: string | string[] }>;
};

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const classesI18n = cache(async (orgSlug: string, lang: string | undefined) => {
  const org = await resolveOrgBySlug(orgSlug).catch(() => null);
  return getPublicT({ lang, dataId: org?.dataId ?? null });
});

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ org }, sp] = await Promise.all([params, searchParams]);
  return { title: (await classesI18n(org, first(sp.lang))).t("public.classes.metaTitle") };
}

/** Public class timetable for an org: seat booking, waitlist join, waitlist offer claim (`?claim=<token>`), emailed confirmation (`?confirm=<token>`). */
export default async function PublicClassesPage({ params, searchParams }: Props) {
  const [{ org }, sp] = await Promise.all([params, searchParams]);
  const i18n = await classesI18n(org, first(sp.lang));
  const claim = first(sp.claim);
  const confirm = first(sp.confirm);
  return (
    <PublicI18n i18n={i18n}>
      <ClassesClient org={org} claimToken={claim && claim.length <= 128 ? claim : null} confirmToken={confirm && confirm.length <= 128 ? confirm : null} />
    </PublicI18n>
  );
}
