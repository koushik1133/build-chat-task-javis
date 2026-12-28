import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { resolveOrgBySlug } from "@/lib/calendar/booking";
import { getOpenPostingBySlug, toPublicPosting } from "@/lib/recruiting/postings";
import { getLayoutI18n } from "@/lib/i18n/document";
import { careersPath } from "@/lib/recruiting/views";
import { salaryText } from "../job-meta";
import { JobMarkdown } from "../markdown";
import { ApplyForm } from "./apply-form";

// Rendering mode: dynamic — a posting can close at any moment.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ org: string; job: string }> };

const load = cache(async (orgSlug: string, jobSlug: string) => {
  const org = await resolveOrgBySlug(orgSlug.slice(0, 80)).catch(() => null);
  if (!org) return null;
  const posting = await getOpenPostingBySlug(org.dataId, jobSlug.slice(0, 60));
  return posting ? { org, job: toPublicPosting(posting) } : null;
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { org, job } = await params;
  const data = await load(org, job);
  const { t } = await getLayoutI18n(data?.org.dataId);
  return { title: data ? `${data.job.title} — ${data.org.name}` : t("public.careers.jobNotFound") };
}

export default async function JobPage({ params }: Props) {
  const { org, job } = await params;
  const data = await load(org, job);
  if (!data) notFound();
  const j = data.job;
  const i18n = await getLayoutI18n(data.org.dataId);
  const { t } = i18n;
  const salary = salaryText(i18n, j);
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <Link href={careersPath(data.org.slug)} className="inline-flex items-center gap-1 text-sm text-primary underline-offset-2 hover:underline"><ArrowLeft className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden /> {t("public.careers.allRoles")}</Link>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">{j.title}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{[data.org.name, j.department, j.location, j.remote ? t("public.careers.remote") : null, t(`public.careers.employment.${j.employment_type}`), salary].filter(Boolean).join(" · ")}</p>
      {j.description_md.trim() && (
        <section className="mt-6" aria-label={t("public.careers.aboutRole")}>
          <JobMarkdown source={j.description_md} />
        </section>
      )}
      <section className="mt-8 rounded-lg border border-border bg-card p-4 sm:p-6" aria-labelledby="apply-heading">
        <h2 id="apply-heading" className="text-lg font-semibold">{t("public.careers.apply")}</h2>
        <ApplyForm orgSlug={data.org.slug} jobSlug={j.slug} orgName={data.org.name} fields={j.form_fields} turnstileSiteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? ""} />
      </section>
    </main>
  );
}
