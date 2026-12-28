/* eslint-disable @next/next/no-img-element -- campaign cover hosts are org-supplied; next/image needs an allow-list */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { resolveOrgBySlug } from "@/lib/memberships/plans";
import { renderMarkdown } from "@/lib/privacy/markdown";
import { getLayoutI18n } from "@/lib/i18n/document";
import { loadPublicCampaign, publicCampaign } from "@/lib/fundraising/public";
import { ProgressBar } from "@/components/fundraising/shared";
import { DonateForm } from "@/components/fundraising/donate-form";
import { StartPageForm } from "@/components/fundraising/start-page-form";

// Rendering mode: dynamic (live totals; the donate form posts to /api/give/...).
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ org: string; campaign: string }> };

async function load(params: Props["params"]) {
  const { org: orgSlug, campaign: slug } = await params;
  const org = await resolveOrgBySlug(orgSlug);
  if (!org) return null;
  const c = await loadPublicCampaign(org.dataId, slug.toLowerCase());
  return c ? { org, orgSlug: orgSlug.toLowerCase(), c } : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const r = await load(params);
  if (!r) return { title: (await getLayoutI18n()).t("public.give.notFoundMeta") };
  return { title: r.c.title, description: r.c.summary ?? undefined, openGraph: { title: r.c.title, description: r.c.summary ?? undefined, images: r.c.cover_url?.startsWith("https://") ? [{ url: r.c.cover_url }] : undefined } };
}

export default async function GiveCampaignPage({ params }: Props) {
  const r = await load(params);
  if (!r) notFound();
  const [campaign, { t, tn, fmt }] = await Promise.all([publicCampaign(r.org.dataId, r.c), getLayoutI18n(r.org.dataId)]);
  return (
    <div className="mx-auto grid w-full max-w-5xl gap-8 px-4 py-8 sm:px-6 md:grid-cols-[1fr_360px]">
      <article aria-labelledby="give-title" className="min-w-0 space-y-4">
        <p className="text-sm"><Link href={`/give/${r.orgSlug}`} className="text-muted-foreground underline-offset-4 hover:underline">{t("public.give.allCampaigns")}</Link></p>
        {campaign.cover_url && <img src={campaign.cover_url} alt="" className="aspect-[16/9] w-full rounded-lg object-cover" />}
        <h1 id="give-title" className="text-2xl font-semibold">{campaign.title}</h1>
        {campaign.summary && <p className="text-muted-foreground">{campaign.summary}</p>}
        <ProgressBar total={campaign.progress.total_minor} goal={campaign.goal_minor} currency={campaign.currency} pct={campaign.progress.pct} />
        <p className="text-sm text-muted-foreground">
          {tn("public.give.donors", campaign.progress.donors)}
          {campaign.progress.matched_minor > 0 ? ` · ${t("public.give.matched", { amount: fmt.money(campaign.progress.matched_minor, campaign.currency) })}` : ""}
          {campaign.ends_at ? ` · ${t(campaign.open ? "public.give.endsOn" : "public.give.endedOn", { date: fmt.date(campaign.ends_at) })}` : ""}
        </p>
        {campaign.story_md && <div className="prose prose-sm max-w-prose dark:prose-invert" dangerouslySetInnerHTML={{ __html: renderMarkdown(campaign.story_md) }} />}
        {campaign.recent.length > 0 && (
          <section aria-labelledby="give-recent">
            <h2 id="give-recent" className="text-sm font-semibold">{t("public.give.recentSupporters")}</h2>
            <ul className="mt-2 flex flex-wrap gap-2 text-sm">
              {campaign.recent.map((x, i) => <li key={`${x.at}-${i}`} className="rounded-full bg-secondary px-3 py-1">{x.recurring ? t("public.give.monthlyTag", { name: x.name }) : x.name}</li>)}
            </ul>
          </section>
        )}
        {campaign.allow_peer_pages && (
          <section aria-labelledby="give-board" className="space-y-3">
            <h2 id="give-board" className="text-lg font-semibold">{t("public.give.supportersFundraising")}</h2>
            {campaign.leaderboard.length === 0 ? <p className="text-sm text-muted-foreground">{t("public.give.beFirst")}</p> : (
              <ol className="divide-y divide-border rounded-lg border border-border">
                {campaign.leaderboard.map((p, i) => (
                  <li key={p.slug} className="flex items-center justify-between gap-3 p-3 text-sm">
                    <span className="min-w-0">
                      <span className="me-2 font-semibold tabular-nums">{i + 1}.</span>
                      <Link href={`/give/${r.orgSlug}/${campaign.slug}/p/${p.slug}`} className="font-medium underline-offset-4 hover:underline">{p.title}</Link>
                      <span className="block truncate text-xs text-muted-foreground">{t("public.give.byOwner", { name: p.owner_name })}</span>
                    </span>
                    <span className="shrink-0 tabular-nums">{fmt.money(p.progress.raised_minor, campaign.currency)}</span>
                  </li>
                ))}
              </ol>
            )}
            {campaign.open && <StartPageForm org={r.orgSlug} campaign={campaign.slug} currency={campaign.currency} />}
          </section>
        )}
      </article>
      <aside aria-label={t("public.give.donate")} className="md:sticky md:top-4 md:self-start">
        {campaign.open ? <DonateForm org={r.orgSlug} campaign={campaign} /> : <div className="rounded-lg border border-border p-4 text-sm text-muted-foreground" role="status">{t("public.give.notTakingGiftsThanks")}</div>}
      </aside>
    </div>
  );
}
