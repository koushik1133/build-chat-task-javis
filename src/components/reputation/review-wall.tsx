import { Star } from "lucide-react";
import type { I18nBundle } from "@/lib/i18n/public";
import type { WallItem } from "@/lib/reputation/reviews";

export function Stars({ rating, label }: { rating: number; label: string }) {
  return (
    <span role="img" aria-label={label} className="inline-flex text-amber-500">
      {[1, 2, 3, 4, 5].map((n) => (
        <Star key={n} className={`h-4 w-4 ${n <= rating ? "fill-current" : "opacity-30"}`} aria-hidden />
      ))}
    </span>
  );
}

/** Collected reviews on the public review page and its embeddable version. */
export function ReviewWallList({ items, i18n, org }: { items: WallItem[]; i18n: I18nBundle; org: string }) {
  const { t, fmt } = i18n;
  return (
    <ul className="mt-6 space-y-4">
      {items.map((r, i) => (
        <li key={i} className="rounded-xl border border-border bg-card p-4 sm:p-5">
          <Stars rating={r.rating} label={t("public.reviews.stars", { rating: fmt.number(r.rating) })} />
          {r.body && <blockquote dir="auto" className="mt-2 whitespace-pre-line text-base [overflow-wrap:anywhere]">{r.body}</blockquote>}
          <p className="mt-2 text-sm text-muted-foreground">
            <bdi>{r.author_name}</bdi> · {fmt.date(r.reviewed_at)}
            {r.source && <> · {t("public.reviews.viaSource", { source: r.source })}</>}
          </p>
          {r.reply && (
            <div className="mt-3 border-s-2 border-border ps-3 text-sm">
              <p className="font-medium">{t("public.reviews.ownerReply", { org })}</p>
              <p dir="auto" className="whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]">{r.reply}</p>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
