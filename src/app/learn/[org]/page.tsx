import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BookOpen, Clock } from "lucide-react";
import { getLayoutI18n } from "@/lib/i18n/document";
import type { I18nBundle } from "@/lib/i18n/public";
import { publicCatalog, resolveLearnOrg } from "@/lib/learning/public";

// Rendering mode: dynamic — the language comes from the request (`?lang=`, cookie, Accept-Language).
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ org: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { org: slug } = await params;
  const org = await resolveLearnOrg(slug).catch(() => null);
  const { t } = await getLayoutI18n(org?.dataId);
  if (!org) return { title: t("public.learn.title") };
  const title = t("public.learn.metaTitle", { org: org.name });
  const description = t("public.learn.metaDescription", { org: org.name });
  return { title, description, alternates: { canonical: `/learn/${org.slug}` }, openGraph: { type: "website", title, description } };
}

function hours({ t, fmt }: I18nBundle, min: number): string {
  if (min <= 0) return "";
  return min < 60 ? t("public.learn.minutesShort", { count: fmt.number(min) }) : t("public.learn.hoursShort", { count: fmt.number(Math.round((min / 60) * 10) / 10) });
}

export default async function CourseCatalogPage({ params }: Props) {
  const { org: slug } = await params;
  const org = await resolveLearnOrg(slug);
  if (!org) notFound();
  const [courses, i18n] = await Promise.all([publicCatalog(org.dataId), getLayoutI18n(org.dataId)]);
  const { t, tn, fmt } = i18n;
  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:py-14">
      <header className="mb-8">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{org.name}</p>
        <h1 className="mt-1 text-balance text-3xl font-semibold tracking-tight">{t("public.learn.title")}</h1>
      </header>
      {courses.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
          <BookOpen className="mx-auto mb-2 h-6 w-6" aria-hidden /> {t("public.learn.empty")}
        </div>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {courses.map((c) => (
            <li key={c.slug} className="flex flex-col overflow-hidden rounded-xl border border-border bg-card">
              {c.has_cover ? (
                // eslint-disable-next-line @next/next/no-img-element -- tenant-uploaded cover served by our own route
                <img src={`/api/learn/${org.slug}/${c.slug}/cover`} alt="" className="aspect-video w-full object-cover" loading="lazy" />
              ) : (
                <div className="flex aspect-video w-full items-center justify-center bg-secondary text-muted-foreground" aria-hidden><BookOpen className="h-8 w-8" /></div>
              )}
              <div className="flex flex-1 flex-col p-4">
                <h2 className="font-semibold"><Link href={`/learn/${org.slug}/${c.slug}`} className="rounded hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{c.title}</Link></h2>
                {c.summary && <p className="mt-1 line-clamp-3 text-sm text-muted-foreground">{c.summary}</p>}
                <p className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-3 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{c.price ? `${fmt.money(c.price.amount_minor, c.price.currency)}${c.price_with_tax_minor ? ` (${t("public.common.withTax", { total: fmt.money(c.price_with_tax_minor, c.price.currency) })})` : ""}` : c.visibility === "members" ? t("public.learn.members") : t("public.learn.free")}</span>
                  <span>{tn("public.learn.lessons", c.lessons)}</span>
                  {c.duration_min > 0 && <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" aria-hidden /> {hours(i18n, c.duration_min)}</span>}
                  {c.level && <span>{c.level}</span>}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
