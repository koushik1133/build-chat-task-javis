import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { ReviewWallList, Stars } from "@/components/reputation/review-wall";
import { publicTestimonials } from "@/lib/engagement/reviews";
import { queryOne } from "@/lib/dsql";
import { getPublicT } from "@/lib/i18n/public-server";
import { publicWall } from "@/lib/reputation/reviews";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ org: string }>; searchParams: Promise<{ lang?: string }> };

async function load(slug: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/i.test(slug)) return null;
  const row = await queryOne<{ owner_user_id: string }>(`SELECT owner_user_id FROM organizations WHERE lower(slug) = lower($1) LIMIT 1`, [slug]).catch(() => null);
  if (!row) return null;
  const [wall, base] = await Promise.all([publicWall(row.owner_user_id).catch(() => null), publicTestimonials(slug).catch(() => null)]);
  return wall && base ? { dataId: row.owner_user_id, wall, name: base.org_name } : null;
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ org }, sp] = await Promise.all([params, searchParams]);
  const data = await load(org);
  const { t } = await getPublicT({ lang: sp.lang, dataId: data?.dataId ?? null });
  return { title: data ? t("public.reviews.heading", { org: data.name }) : t("public.reviews.title"), robots: { index: false, follow: false } };
}

/** Embeddable review wall: the /p area may be framed by the business's own website. */
export default async function ReviewWallEmbed({ params, searchParams }: Props) {
  const [{ org }, sp] = await Promise.all([params, searchParams]);
  const data = await load(org);
  if (!data) notFound();
  const i18n = await getPublicT({ lang: sp.lang, dataId: data.dataId });
  const { t, fmt } = i18n;
  return (
    <PublicI18n i18n={i18n} className="mx-auto max-w-3xl px-4 py-6">
      <h1 className="text-lg font-semibold">{t("public.reviews.heading", { org: data.name })}</h1>
      {data.wall.average !== null && (
        <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <Stars rating={Math.round(data.wall.average)} label={t("public.reviews.stars", { rating: fmt.number(Math.round(data.wall.average)) })} />
          {t("public.reviews.average", { average: fmt.number(data.wall.average, { minimumFractionDigits: 0, maximumFractionDigits: 1 }) })} · {t("public.reviews.count", { count: fmt.number(data.wall.count) })}
        </p>
      )}
      {data.wall.items.length === 0 ? <p className="mt-6 text-sm text-muted-foreground">{t("public.reviews.empty")}</p> : <ReviewWallList items={data.wall.items} i18n={i18n} org={data.name} />}
    </PublicI18n>
  );
}
