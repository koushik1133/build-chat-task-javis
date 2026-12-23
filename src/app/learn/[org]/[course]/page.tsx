import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { ArrowLeft, Award, Clock, Eye, Lock } from "lucide-react";
import { Markdown } from "@/components/markdown";
import { CourseCta } from "@/components/learning/course-cta";
import { getLayoutI18n } from "@/lib/i18n/document";
import { getPublicCourse, resolveLearnOrg } from "@/lib/learning/public";
import { minorToText } from "@/lib/money/minor";

// Rendering mode: dynamic — the language comes from the request (`?lang=`, cookie, Accept-Language).
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ org: string; course: string }> };

const load = cache(async (orgSlug: string, slug: string) => {
  const org = await resolveLearnOrg(orgSlug);
  if (!org) return null;
  const course = await getPublicCourse(org.dataId, slug);
  return course ? { org, course } : null;
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { org, course } = await params;
  const r = await load(org, course).catch(() => null);
  const { t } = await getLayoutI18n(r?.org.dataId);
  if (!r) return { title: t("public.learn.course") };
  const title = `${r.course.title} · ${r.org.name}`;
  const description = r.course.summary ?? t("public.learn.courseMetaDescription", { org: r.org.name });
  return {
    title,
    description,
    alternates: { canonical: `/learn/${r.org.slug}/${r.course.slug}` },
    openGraph: { type: "website", title, description, ...(r.course.has_cover ? { images: [{ url: `/api/learn/${r.org.slug}/${r.course.slug}/cover` }] } : {}) },
  };
}

export default async function CourseLandingPage({ params }: Props) {
  const { org: orgSlug, course: slug } = await params;
  const r = await load(orgSlug, slug);
  if (!r) notFound();
  const { org, course } = r;
  const { t, tn, fmt } = await getLayoutI18n(org.dataId);
  const previews = course.sections.flatMap((s) => s.lessons).filter((l) => l.preview);
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Course",
    name: course.title,
    description: course.summary ?? undefined,
    provider: { "@type": "Organization", name: org.name },
    ...(course.price ? { offers: { "@type": "Offer", price: minorToText(course.price.amount_minor, course.price.currency), priceCurrency: course.price.currency, category: "Paid" } } : {}),
  };
  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:py-12">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <Link href={`/learn/${org.slug}`} className="inline-flex min-h-11 items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0">
        <ArrowLeft className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden /> {t("public.learn.allCourses")}
      </Link>
      <div className="mt-4 grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0">
          <h1 className="text-balance text-3xl font-semibold tracking-tight">{course.title}</h1>
          {course.summary && <p className="mt-2 text-lg text-muted-foreground">{course.summary}</p>}
          <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
            <span>{tn("public.learn.lessons", course.lessons)}</span>
            {course.duration_min > 0 && <span className="inline-flex items-center gap-1"><Clock className="h-4 w-4" aria-hidden /> {t("public.learn.minutesShort", { count: fmt.number(course.duration_min) })}</span>}
            {course.level && <span>{course.level}</span>}
            {course.certificate && <span className="inline-flex items-center gap-1"><Award className="h-4 w-4" aria-hidden /> {t("public.learn.certificate")}</span>}
          </p>
          {course.has_cover && (
            // eslint-disable-next-line @next/next/no-img-element -- tenant-uploaded cover served by our own route
            <img src={`/api/learn/${org.slug}/${course.slug}/cover`} alt="" className="mt-6 aspect-video w-full rounded-xl object-cover" />
          )}
          {course.description_md && <div className="mt-6 [&_ul]:list-disc [&_ul]:ps-5 [&_ol]:list-decimal [&_ol]:ps-5 [&_li]:my-1 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:font-semibold"><Markdown>{course.description_md}</Markdown></div>}
          <section aria-labelledby="curriculum" className="mt-8">
            <h2 id="curriculum" className="text-lg font-semibold">{t("public.learn.curriculum")}</h2>
            <ol className="mt-3 space-y-4">
              {course.sections.map((s, i) => (
                <li key={`${i}-${s.title}`} className="rounded-lg border border-border bg-card">
                  <h3 className="border-b border-border px-4 py-2 text-sm font-medium">{i + 1}. {s.title}</h3>
                  <ul className="divide-y divide-border">
                    {s.lessons.map((l) => (
                      <li key={l.id} className="flex items-center gap-2 px-4 py-2 text-sm">
                        {l.is_preview ? <Eye className="h-4 w-4 shrink-0 text-primary" aria-hidden /> : <Lock className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />}
                        <span className="min-w-0 flex-1">{l.title}{l.preview && <a href={`#preview-${l.id}`} className="ms-2 text-xs text-primary underline-offset-4 hover:underline">{t("public.learn.preview")}</a>}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">{t(`public.learn.kind.${l.kind}`)}{l.duration_min ? ` · ${t("public.learn.minutesShort", { count: fmt.number(l.duration_min) })}` : ""}</span>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
          </section>
          {previews.length > 0 && (
            <section aria-labelledby="previews" className="mt-8 space-y-6">
              <h2 id="previews" className="text-lg font-semibold">{t("public.learn.freePreviews")}</h2>
              {previews.map((l) => (
                <article key={l.id} id={`preview-${l.id}`} className="scroll-mt-6 rounded-xl border border-border bg-card p-4 sm:p-6">
                  <h3 className="font-semibold">{l.title}</h3>
                  {l.preview?.video && (
                    <div className="mt-3 aspect-video w-full overflow-hidden rounded-lg bg-black">
                      {l.preview.video.provider === "mp4" ? (
                        <video src={l.preview.video.src} controls preload="metadata" className="h-full w-full"><track kind="captions" /></video>
                      ) : (
                        <iframe src={l.preview.video.src} title={l.title} className="h-full w-full" allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-presentation allow-popups" loading="lazy" />
                      )}
                    </div>
                  )}
                  {l.preview?.body_md && <div className="mt-3 [&_ul]:list-disc [&_ul]:ps-5 [&_ol]:list-decimal [&_ol]:ps-5 [&_li]:my-1 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:font-semibold"><Markdown>{l.preview.body_md}</Markdown></div>}
                </article>
              ))}
            </section>
          )}
        </div>
        <aside className="lg:sticky lg:top-6 lg:self-start">
          <div className="rounded-xl border border-border bg-card p-5">
            <p className="text-2xl font-semibold tabular-nums">{course.price ? fmt.money(course.price.amount_minor, course.price.currency) : course.access.kind === "membership" ? t("public.learn.includedWithMembership") : course.access.kind === "free" ? t("public.learn.free") : t("public.learn.byInvitation")}</p>
            {course.price && course.price_with_tax_minor && <p className="text-sm font-medium tabular-nums">{t("public.common.withTax", { total: fmt.money(course.price_with_tax_minor, course.price.currency) })}</p>}
            <div className="mt-4">
              <CourseCta orgSlug={org.slug} courseSlug={course.slug} access={course.access} />
            </div>
            <p className="mt-4 text-xs text-muted-foreground">{t("public.learn.alreadyEnrolled")}</p>
          </div>
        </aside>
      </div>
    </div>
  );
}
