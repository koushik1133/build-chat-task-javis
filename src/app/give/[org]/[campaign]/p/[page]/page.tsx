import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { resolveOrgBySlug } from "@/lib/memberships/plans";
import { renderMarkdown } from "@/lib/privacy/markdown";
import { loadPublicCampaign, publicCampaign } from "@/lib/fundraising/public";
import { getPageBySlug } from "@/lib/fundraising/pages";
import { ProgressBar } from "@/components/fundraising/shared";
import { DonateForm } from "@/components/fundraising/donate-form";
import { VerifyPage } from "@/components/fundraising/verify-page";

// Rendering mode: dynamic (live totals, token confirmation).
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ org: string; campaign: string; page: string }>; searchParams: Promise<{ verify?: string }> };

async function load(params: Props["params"]) {
  const { org: orgSlug, campaign: slug, page } = await params;
  const org = await resolveOrgBySlug(orgSlug);
  if (!org) return null;
  const c = await loadPublicCampaign(org.dataId, slug.toLowerCase());
  if (!c || !c.allow_peer_pages) return null;
  const p = await getPageBySlug(org.dataId, c.id, page.toLowerCase(), c.currency);
  return p ? { org, orgSlug: orgSlug.toLowerCase(), c, p } : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const r = await load(params);
  if (!r || r.p.status !== "active") return { title: "Fundraising page", robots: { index: false, follow: false } };
  return { title: `${r.p.title} · ${r.c.title}`, description: `${r.p.owner_name} is fundraising for ${r.c.title}.` };
}

export default async function PeerPage({ params, searchParams }: Props) {
  const [r, sp] = await Promise.all([load(params), searchParams]);
  if (!r) notFound();
  const { c, p, orgSlug } = r;
  if (p.status === "pending") {
    if (!sp.verify) notFound();
    return (
      <div className="mx-auto w-full max-w-xl px-4 py-10 sm:px-6">
        <VerifyPage org={orgSlug} campaign={c.slug} page={p.slug} token={sp.verify} title={p.title} />
      </div>
    );
  }
  if (p.status !== "active") notFound();
  const campaign = await publicCampaign(r.org.dataId, c);
  return (
    <div className="mx-auto grid w-full max-w-5xl gap-8 px-4 py-8 sm:px-6 md:grid-cols-[1fr_360px]">
      <article aria-labelledby="peer-title" className="min-w-0 space-y-4">
        <p className="text-sm"><Link href={`/give/${orgSlug}/${c.slug}`} className="text-muted-foreground underline-offset-4 hover:underline">{c.title}</Link></p>
        <h1 id="peer-title" className="text-2xl font-semibold">{p.title}</h1>
        <p className="text-sm text-muted-foreground">{p.owner_name} is fundraising for {c.title}.</p>
        <ProgressBar total={p.progress.raised_minor} goal={p.goal_minor} currency={c.currency} pct={p.progress.pct} />
        <p className="text-sm text-muted-foreground">{p.progress.donors} supporter{p.progress.donors === 1 ? "" : "s"}</p>
        {p.story_md && <div className="prose prose-sm max-w-prose dark:prose-invert" dangerouslySetInnerHTML={{ __html: renderMarkdown(p.story_md) }} />}
      </article>
      <aside aria-label="Donate" className="md:sticky md:top-4 md:self-start">
        {campaign.open ? <DonateForm org={orgSlug} campaign={campaign} page={p.slug} /> : <div className="rounded-lg border border-border p-4 text-sm text-muted-foreground" role="status">This campaign is not taking gifts right now.</div>}
      </aside>
    </div>
  );
}
