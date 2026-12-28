/* eslint-disable @next/next/no-img-element -- campaign cover hosts are org-supplied; next/image needs an allow-list */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { HandHeart } from "lucide-react";
import { getBranding } from "@/lib/branding";
import { namedBranding } from "@/components/branding/named-branding";
import { resolveOrgBySlug } from "@/lib/memberships/plans";
import { getLayoutI18n } from "@/lib/i18n/document";
import type { I18nBundle } from "@/lib/i18n/public";
import { publicCampaigns } from "@/lib/fundraising/public";
import { ProgressBar } from "@/components/fundraising/shared";

// Rendering mode: dynamic (per-org data, live totals).
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ org: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { org: slug } = await params;
  const org = await resolveOrgBySlug(slug);
  const { t } = await getLayoutI18n(org?.dataId);
  if (!org) return { title: t("public.give.notFoundMeta") };
  const b = await getBranding(org.dataId).catch(() => null);
  const name = b ? namedBranding(b, org.name).brand_name : org.name;
  return { title: t("public.give.metaTitle", { org: name }), description: t("public.give.metaDescription", { org: name }) };
}

export default async function GiveOrgPage({ params }: Props) {
  const { org: slug } = await params;
  const org = await resolveOrgBySlug(slug);
  if (!org) notFound();
  const [campaigns, branding] = await Promise.all([publicCampaigns(org.dataId), getBranding(org.dataId).catch(() => null)]);
  const name = branding ? namedBranding(branding, org.name).brand_name : org.name;
  const i18n = await getLayoutI18n(org.dataId);
  const { t } = i18n;
  const open = campaigns.filter((c) => c.open);
  const past = campaigns.filter((c) => !c.open);
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold">{t("public.give.heading", { org: name })}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{t("public.give.intro")}</p>
      {campaigns.length === 0 ? (
        <div className="mt-8 rounded-lg border border-border p-8 text-center text-sm text-muted-foreground">
          <HandHeart className="mx-auto mb-2 h-6 w-6" aria-hidden />
          {t("public.give.empty")}
        </div>
      ) : (
        <>
          <CampaignGrid i18n={i18n} org={slug} items={open} />
          {past.length > 0 && (
            <section aria-labelledby="give-past" className="mt-10">
              <h2 id="give-past" className="text-lg font-semibold">{t("public.give.pastCampaigns")}</h2>
              <CampaignGrid i18n={i18n} org={slug} items={past} />
            </section>
          )}
        </>
      )}
    </div>
  );
}

function CampaignGrid({ i18n, org, items }: { i18n: I18nBundle; org: string; items: Awaited<ReturnType<typeof publicCampaigns>> }) {
  if (items.length === 0) return null;
  const { t, tn, fmt } = i18n;
  return (
    <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {items.map((c) => (
        <li key={c.slug} className="flex flex-col overflow-hidden rounded-lg border border-border bg-card">
          {c.cover_url && <img src={c.cover_url} alt="" className="aspect-[16/9] w-full object-cover" loading="lazy" />}
          <div className="flex flex-1 flex-col p-4">
            <h3 className="font-semibold">
              <Link href={`/give/${org}/${c.slug}`} className="underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{c.title}</Link>
            </h3>
            {c.summary && <p className="mt-1 line-clamp-3 text-sm text-muted-foreground">{c.summary}</p>}
            <ProgressBar className="mt-auto pt-4" total={c.progress.total_minor} goal={c.goal_minor} currency={c.currency} pct={c.progress.pct} />
            <p className="mt-1 text-xs text-muted-foreground">{tn("public.give.donors", c.progress.donors)}{!c.open ? ` · ${t("public.give.closed")}` : c.goal_minor > 0 ? ` · ${t("public.give.goal", { amount: fmt.money(c.goal_minor, c.currency) })}` : ""}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}
