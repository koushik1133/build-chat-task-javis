import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import { publicNoticeBySlug } from "@/lib/privacy/notices";
import { renderMarkdown } from "@/lib/privacy/markdown";
import { queryOne } from "@/lib/dsql";
import { LOCALE_LABELS, toLocale } from "@/lib/i18n/core";
import { getPublicT } from "@/lib/i18n/public-server";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { cn } from "@/lib/utils";

/** Public privacy notice by org slug. Rendering mode: dynamic (per-org content, no auth). */

type Props = { params: Promise<{ org: string }>; searchParams: Promise<{ lang?: string }> };

/** Languages a business can publish its notice in (see POST /api/privacy/notices). */
const NOTICE_LANGS = ["en", "es", "hi"] as const;
type NoticeLang = (typeof NOTICE_LANGS)[number];
const isNoticeLang = (v: string): v is NoticeLang => (NOTICE_LANGS as readonly string[]).includes(v);

/** Org data id behind the slug — supplies the org's default language and timezone. */
const orgDataId = cache(async (slug: string): Promise<string | null> => {
  if (!slug || slug.length > 80) return null;
  const row = await queryOne<{ owner_user_id: string }>(`SELECT owner_user_id FROM organizations WHERE slug = $1`, [slug]).catch(() => null);
  return row?.owner_user_id ?? null;
});

/** Split a translated sentence around one placeholder so a React node can sit inside it. */
function around(template: string): [string, string] {
  const i = template.indexOf("\u0000");
  return i < 0 ? [template, ""] : [template.slice(0, i), template.slice(i + 1)];
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ org }, sp] = await Promise.all([params, searchParams]);
  const [data, dataId] = await Promise.all([publicNoticeBySlug(org), orgDataId(org)]);
  const { t } = await getPublicT({ lang: sp.lang, dataId });
  return { title: data ? t("public.privacy.metaTitle", { org: data.org.name }) : t("public.privacy.title"), robots: { index: true, follow: false } };
}

export default async function PublicPrivacyNoticePage({ params, searchParams }: Props) {
  const [{ org }, sp] = await Promise.all([params, searchParams]);
  const i18n = await getPublicT({ lang: sp.lang, dataId: await orgDataId(org) });
  const { t, tn, fmt } = i18n;
  // The notice body is written by the business in a few languages: ask for the page language (falls back to English).
  const data = await publicNoticeBySlug(org, i18n.locale);
  if (!data) notFound();

  const noticeLang = toLocale(data.notice?.locale) ?? "en";
  const activeLang: NoticeLang = isNoticeLang(noticeLang) ? noticeLang : "en";
  const fellBack = Boolean(data.notice) && noticeLang !== i18n.locale;
  const hasContact = Boolean(data.grievance.grievance_officer_name || data.grievance.grievance_officer_email);
  const officer = data.grievance.grievance_officer_name ?? t("public.privacy.officerFallback");
  const email = data.grievance.grievance_officer_email;
  const [emailPre, emailPost] = around(t("public.privacy.contactOfficerAt", { name: officer, email: "\u0000" }));

  return (
    <PublicI18n i18n={i18n}>
      <article className="mx-auto max-w-3xl px-4 py-10 sm:py-14">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs uppercase tracking-wide text-muted-foreground [overflow-wrap:anywhere]">{data.org.name}</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight">{t("public.privacy.title")}</h1>
          </div>
          <nav aria-label={t("public.privacy.noticeLanguage")} className="flex items-center gap-1 rounded-lg border border-border bg-card p-1 text-xs">
            {NOTICE_LANGS.map((l) => {
              const active = l === activeLang;
              return (
                <a
                  key={l}
                  href={`/p/privacy/${encodeURIComponent(org)}?lang=${l}`}
                  hrefLang={l}
                  lang={l}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "inline-flex min-h-11 items-center rounded-md px-3 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8",
                    active ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
                  )}
                >
                  {LOCALE_LABELS[l]}
                </a>
              );
            })}
          </nav>
        </div>
        {data.notice ? (
          <>
            <p className="mt-1 text-xs text-muted-foreground">
              {t("public.privacy.versionLine", { version: fmt.number(data.notice.version), date: fmt.date(data.notice.published_at, { dateStyle: "medium" }) })}
            </p>
            {fellBack && <p className="mt-3 text-xs text-muted-foreground">{t("public.privacy.shownInFallback", { language: LOCALE_LABELS[noticeLang] })}</p>}
            <div
              lang={noticeLang}
              dir="auto"
              className="mt-6 space-y-3 text-sm leading-relaxed [overflow-wrap:anywhere] [&_a]:underline [&_h2]:mt-6 [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:mt-4 [&_h3]:font-semibold [&_li]:ms-5 [&_ol]:list-decimal [&_ul]:list-disc"
              dangerouslySetInnerHTML={{ __html: renderMarkdown(data.notice.body_md) }}
            />
          </>
        ) : (
          <p className="mt-6 text-sm text-muted-foreground">{t("public.privacy.notPublished", { org: data.org.name })}</p>
        )}
        <section className="mt-10 rounded-xl border border-border bg-card p-5 text-sm">
          <h2 className="font-semibold">{t("public.privacy.rightsTitle")}</h2>
          <p className="mt-2 text-muted-foreground [overflow-wrap:anywhere]">
            {t("public.privacy.rightsText")}{" "}
            {hasContact ? (
              email ? (
                <>
                  {emailPre}
                  <a className="underline" href={`mailto:${email}`} dir="ltr">{email}</a>
                  {emailPost}
                </>
              ) : (
                t("public.privacy.contactOfficer", { name: officer })
              )
            ) : (
              t("public.privacy.contactOrg", { org: data.org.name })
            )}{" "}
            {tn("public.privacy.responseDays", data.grievance.dsr_due_days, { count: fmt.number(data.grievance.dsr_due_days) })}
          </p>
        </section>
      </article>
    </PublicI18n>
  );
}
