import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { ArrowLeft, Award, Clock, Eye, Lock } from "lucide-react";
import { Markdown } from "@/components/markdown";
import { CourseCta } from "@/components/learning/course-cta";
import { fmtMoney } from "@/lib/money/format";
import { getPublicCourse, resolveLearnOrg } from "@/lib/learning/public";
import { LESSON_KIND_LABEL } from "@/lib/learning/pure";

// Rendering mode: ISR (60 s) — landing pages are public, cacheable and SEO-indexed.
export const revalidate = 60;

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
  if (!r) return { title: "Course" };
  const title = `${r.course.title} · ${r.org.name}`;
  const description = r.course.summary ?? `A course from ${r.org.name}.`;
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
  const previews = course.sections.flatMap((s) => s.lessons).filter((l) => l.preview);
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Course",
    name: course.title,
    description: course.summary ?? undefined,
    provider: { "@type": "Organization", name: org.name },
    ...(course.price ? { offers: { "@type": "Offer", price: (course.price.amount_minor / 100).toFixed(2), priceCurrency: course.price.currency, category: "Paid" } } : {}),
  };
  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:py-12">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <Link href={`/learn/${org.slug}`} className="inline-flex min-h-11 items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0">
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> All courses
      </Link>
      <div className="mt-4 grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0">
          <h1 className="text-balance text-3xl font-semibold tracking-tight">{course.title}</h1>
          {course.summary && <p className="mt-2 text-lg text-muted-foreground">{course.summary}</p>}
          <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
            <span>{course.lessons} lessons</span>
            {course.duration_min > 0 && <span className="inline-flex items-center gap-1"><Clock className="h-4 w-4" aria-hidden /> {course.duration_min} min</span>}
            {course.level && <span>{course.level}</span>}
            {course.certificate && <span className="inline-flex items-center gap-1"><Award className="h-4 w-4" aria-hidden /> Certificate</span>}
          </p>
          {course.has_cover && (
            // eslint-disable-next-line @next/next/no-img-element -- tenant-uploaded cover served by our own route
            <img src={`/api/learn/${org.slug}/${course.slug}/cover`} alt="" className="mt-6 aspect-video w-full rounded-xl object-cover" />
          )}
          {course.description_md && <div className="mt-6"><Markdown>{course.description_md}</Markdown></div>}
          <section aria-labelledby="curriculum" className="mt-8">
            <h2 id="curriculum" className="text-lg font-semibold">What you will learn</h2>
            <ol className="mt-3 space-y-4">
              {course.sections.map((s, i) => (
                <li key={`${i}-${s.title}`} className="rounded-lg border border-border bg-card">
                  <h3 className="border-b border-border px-4 py-2 text-sm font-medium">{i + 1}. {s.title}</h3>
                  <ul className="divide-y divide-border">
                    {s.lessons.map((l) => (
                      <li key={l.id} className="flex items-center gap-2 px-4 py-2 text-sm">
                        {l.is_preview ? <Eye className="h-4 w-4 shrink-0 text-primary" aria-hidden /> : <Lock className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />}
                        <span className="min-w-0 flex-1">{l.title}{l.preview && <a href={`#preview-${l.id}`} className="ms-2 text-xs text-primary underline-offset-4 hover:underline">Preview</a>}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">{LESSON_KIND_LABEL[l.kind]}{l.duration_min ? ` · ${l.duration_min} min` : ""}</span>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
          </section>
          {previews.length > 0 && (
            <section aria-labelledby="previews" className="mt-8 space-y-6">
              <h2 id="previews" className="text-lg font-semibold">Free previews</h2>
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
                  {l.preview?.body_md && <div className="mt-3"><Markdown>{l.preview.body_md}</Markdown></div>}
                </article>
              ))}
            </section>
          )}
        </div>
        <aside className="lg:sticky lg:top-6 lg:self-start">
          <div className="rounded-xl border border-border bg-card p-5">
            <p className="text-2xl font-semibold tabular-nums">{course.price ? fmtMoney(course.price.amount_minor, course.price.currency) : course.access.kind === "membership" ? "Included with membership" : course.access.kind === "free" ? "Free" : "By invitation"}</p>
            <div className="mt-4">
              <CourseCta orgSlug={org.slug} courseSlug={course.slug} access={course.access} />
            </div>
            <p className="mt-4 text-xs text-muted-foreground">Already enrolled? Use the link in your email or request a new one from your customer portal.</p>
          </div>
        </aside>
      </div>
    </div>
  );
}
