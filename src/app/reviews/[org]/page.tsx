import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import { publicTestimonials } from "@/lib/engagement/reviews";
import { queryOne } from "@/lib/dsql";
import { getPublicT } from "@/lib/i18n/public-server";
import { ReviewWallList, Stars } from "@/components/reputation/review-wall";
import { publicWall } from "@/lib/reputation/reviews";
import { PublicI18n } from "@/components/i18n/public-i18n";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ org: string }>; searchParams: Promise<{ lang?: string }> };

/** Org data id behind a reviews slug — supplies the org's default language and number format. */
const orgDataId = cache(async (slug: string): Promise<string | null> => {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/i.test(slug)) return null;
  const row = await queryOne<{ owner_user_id: string }>(`SELECT owner_user_id FROM organizations WHERE lower(slug) = lower($1) LIMIT 1`, [slug]).catch(() => null);
  return row?.owner_user_id ?? null;
});

const loadReviews = cache((slug: string) => publicTestimonials(slug).catch(() => null));

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ org }, sp] = await Promise.all([params, searchParams]);
  const [data, dataId] = await Promise.all([loadReviews(org), orgDataId(org)]);
  const { t } = await getPublicT({ lang: sp.lang, dataId });
  return {
    title: data ? t("public.reviews.heading", { org: data.org_name }) : t("public.reviews.title"),
    description: data ? t("public.reviews.metaDescription", { org: data.org_name }) : undefined,
    robots: { index: true, follow: true },
  };
}

export default async function ReviewsPage({ params, searchParams }: Props) {
  const [{ org }, sp] = await Promise.all([params, searchParams]);
  const [data, dataId] = await Promise.all([loadReviews(org), orgDataId(org)]);
  if (!data) notFound();
  const wall = dataId ? await publicWall(dataId).catch(() => null) : null;
  // Collected reviews carry the rating once there are any; until then it is the testimonials' own average.
  const average = wall && wall.count > 0 ? wall.average : data.average;
  const i18n = await getPublicT({ lang: sp.lang, dataId });
  const { t, fmt } = i18n;
  const stars = (rating: number) => t("public.reviews.stars", { rating: fmt.number(rating) });
  const ld = data.items.length
    ? { "@context": "https://schema.org", "@type": "Organization", name: data.org_name, ...(data.average !== null ? { aggregateRating: { "@type": "AggregateRating", ratingValue: data.average, reviewCount: data.items.filter((i) => i.rating !== null).length, bestRating: 5 } } : {}), review: data.items.slice(0, 20).map((i) => ({ "@type": "Review", reviewBody: i.quote, author: { "@type": "Person", name: i.author_name }, ...(i.rating !== null ? { reviewRating: { "@type": "Rating", ratingValue: i.rating, bestRating: 5 } } : {}) })) }
    : null;
  return (
    <PublicI18n i18n={i18n}>
      <h1 className="text-2xl font-semibold tracking-tight">{t("public.reviews.heading", { org: data.org_name })}</h1>
      {average !== null && (
        <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <Stars rating={Math.round(average)} label={stars(Math.round(average))} />{" "}
          {t("public.reviews.average", { average: fmt.number(average, { minimumFractionDigits: 0, maximumFractionDigits: 1 }) })}
          {wall && wall.count > 0 && <> · {t("public.reviews.count", { count: fmt.number(wall.count) })}</>}
        </p>
      )}
      {data.items.length === 0 && !wall?.items.length ? (
        <p className="mt-8 text-sm text-muted-foreground">{t("public.reviews.empty")}</p>
      ) : data.items.length === 0 ? null : (
        <ul className="mt-6 space-y-4">
          {data.items.map((item, i) => (
            <li key={i} className="rounded-xl border border-border bg-card p-4 sm:p-5">
              {item.rating !== null && <Stars rating={item.rating} label={stars(item.rating)} />}
              {/* Customer-written: let the browser pick the direction of each quote. */}
              <blockquote dir="auto" className="mt-2 whitespace-pre-line text-base">{item.quote}</blockquote>
              <p dir="auto" className="mt-2 text-sm text-muted-foreground">{item.author_name}</p>
            </li>
          ))}
        </ul>
      )}
      {wall && wall.items.length > 0 && <ReviewWallList items={wall.items} i18n={i18n} org={data.org_name} />}
      {ld && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(ld).replace(/</g, "\\u003c") }} />}
    </PublicI18n>
  );
}
