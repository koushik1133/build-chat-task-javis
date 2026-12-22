import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { Markdown } from "@/components/markdown";
import { ArticleViewBeacon } from "@/components/help/view-beacon";
import { getHelpCenterOrg, getPublicArticle } from "@/lib/kb/articles";
import { getPublicT } from "@/lib/i18n/public-server";
import { PublicI18n } from "@/components/i18n/public-i18n";

// Rendering mode: dynamic. The help layout reads request headers (branding by
// path) and the chrome follows the visitor's language (?lang=, cookie,
// Accept-Language), so this page is rendered per request; `revalidate` only
// bounds the data cache. View counting is a client beacon (POST /api/help/view).
/** Many articles start with their own title as a heading; the page already shows it above. */
function withoutRepeatedTitle(body: string, title: string): string {
  const m = /^\s*#{1,3}[ \t]+(.+?)[ \t]*(?:\r?\n|$)/.exec(body);
  return m && m[1].trim().toLowerCase() === title.trim().toLowerCase() ? body.slice(m[0].length) : body;
}

export const revalidate = 60;

type Props = { params: Promise<{ org: string; slug: string }>; searchParams: Promise<{ lang?: string }> };

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ org: orgSlug, slug }, sp] = await Promise.all([params, searchParams]);
  const org = await getHelpCenterOrg(orgSlug).catch(() => null);
  const { t } = await getPublicT({ lang: sp.lang, dataId: org?.dataId });
  if (!org) return { title: t("public.help.title") };
  const article = await getPublicArticle(org.dataId, slug, { countView: false }).catch(() => null);
  if (!article) return { title: t("public.help.metaTitle", { org: org.name }) };
  return {
    title: `${article.title} · ${org.name}`,
    description: article.excerpt ?? undefined,
    openGraph: { type: "article", title: article.title, description: article.excerpt ?? undefined },
  };
}

/** Split a translated sentence around one placeholder so a React node can sit inside it. */
function around(template: string): [string, string] {
  const i = template.indexOf("\u0000");
  return i < 0 ? [template, ""] : [template.slice(0, i), template.slice(i + 1)];
}

export default async function HelpArticlePage({ params, searchParams }: Props) {
  const [{ org: orgSlug, slug }, sp] = await Promise.all([params, searchParams]);
  const org = await getHelpCenterOrg(orgSlug);
  if (!org) notFound();
  const article = await getPublicArticle(org.dataId, slug, { countView: false });
  if (!article) notFound();

  const i18n = await getPublicT({ lang: sp.lang, dataId: org.dataId });
  const { t, fmt } = i18n;
  const updatedAt = article.published_at ?? article.updated_at;
  const [updatedPre, updatedPost] = around(t("public.help.updated", { date: "\u0000" }));

  return (
    <PublicI18n i18n={i18n} className="mx-auto max-w-3xl px-4 py-10 sm:py-14">
      <Link href={`/help/${org.slug}`} className="inline-flex min-h-11 items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0">
        <ArrowLeft className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" /> {t("public.help.orgHelpCenter", { org: org.name })}
      </Link>
      <article className="mt-5 rounded-xl border border-border bg-card p-5 sm:p-8">
        <header className="mb-6 border-b border-border pb-5">
          {article.category && <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{article.category.replace(/-/g, " ")}</p>}
          <h1 className="mt-1 text-balance text-2xl font-semibold tracking-tight">{article.title}</h1>
          <p className="mt-2 text-xs text-muted-foreground">{updatedPre}<time dateTime={updatedAt}>{fmt.date(updatedAt, { dateStyle: "medium" })}</time>{updatedPost}</p>
        </header>
        <div className="[&_ul]:list-disc [&_ul]:ps-5 [&_ol]:list-decimal [&_ol]:ps-5 [&_li]:my-1 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:font-semibold">
          <Markdown>{withoutRepeatedTitle(article.body_md, article.title)}</Markdown>
        </div>
        {article.tags.length > 0 && (
          <ul aria-label={t("public.help.tags")} className="mt-8 flex flex-wrap gap-1.5">
            {article.tags.map((t) => <li key={t} className="rounded-full bg-secondary px-2 py-0.5 text-[11px] text-muted-foreground">{t}</li>)}
          </ul>
        )}
      </article>
      <footer className="mt-10 text-center text-[11px] text-muted-foreground">{t("public.help.orgHelpCenter", { org: org.name })}</footer>
      <ArticleViewBeacon org={org.slug} slug={slug} />
    </PublicI18n>
  );
}
