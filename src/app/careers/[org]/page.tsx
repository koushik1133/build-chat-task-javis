import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { notFound } from "next/navigation";
import { resolveOrgBySlug } from "@/lib/calendar/booking";
import { listPublicPostings } from "@/lib/recruiting/postings";
import { getLayoutI18n } from "@/lib/i18n/document";
import { careersPath } from "@/lib/recruiting/views";
import { salaryText } from "./job-meta";

// Rendering mode: dynamic — open postings change at any time.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ org: string }> };

const load = cache(async (orgSlug: string) => {
  const org = await resolveOrgBySlug(orgSlug.slice(0, 80)).catch(() => null);
  if (!org) return null;
  return { org, jobs: await listPublicPostings(org.dataId) };
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { org } = await params;
  const data = await load(org);
  const { t } = await getLayoutI18n(data?.org.dataId);
  return { title: data ? t("public.careers.heading", { org: data.org.name }) : t("public.careers.title"), description: data ? t("public.careers.metaDescription", { org: data.org.name }) : undefined };
}

export default async function CareersPage({ params }: Props) {
  const { org } = await params;
  const data = await load(org);
  if (!data) notFound();
  const i18n = await getLayoutI18n(data.org.dataId);
  const { t, tn } = i18n;
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight">{t("public.careers.heading", { org: data.org.name })}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{data.jobs.length ? tn("public.careers.openRoles", data.jobs.length) : t("public.careers.empty")}</p>
      {data.jobs.length > 0 && (
        <ul className="mt-6 space-y-3">
          {data.jobs.map((j) => {
            const salary = salaryText(i18n, j);
            return (
              <li key={j.slug}>
                <Link href={careersPath(data.org.slug, j.slug)} className="block rounded-lg border border-border bg-card p-4 transition-colors hover:bg-secondary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none">
                  <span className="block font-medium">{j.title}</span>
                  <span className="mt-1 block text-sm text-muted-foreground">{[j.department, j.location, j.remote ? t("public.careers.remote") : null, t(`public.careers.employment.${j.employment_type}`), salary].filter(Boolean).join(" · ")}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
