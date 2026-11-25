import type { Metadata } from "next";
import { CheckCircle2, Circle, ExternalLink, PackageCheck, RotateCcw, Truck } from "lucide-react";
import { resolveTracking, type PublicShipment } from "@/lib/shipping/public";
import { hexToHslTriplet } from "@/lib/branding";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getShopI18n } from "@/components/shop/shop-i18n";
import { statusLabel } from "@/components/shop/labels";
import type { I18nBundle } from "@/lib/i18n/public";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ token: string }>; searchParams: Promise<{ lang?: string | string[] }> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const { t } = await getShopI18n({ dataId: null, lang: (await searchParams).lang });
  return { title: t("public.track.metaTitle"), robots: { index: false, follow: false } };
}

const STEPS = ["label_purchased", "in_transit", "out_for_delivery", "delivered"] as const;

/** Org timezone when the org has one; otherwise UTC, labelled as such. */
function when(i18n: I18nBundle, iso: string): string {
  if (i18n.timezone) return i18n.fmt.dateTime(iso);
  return i18n.t("public.track.utc", { time: i18n.fmt.dateTime(iso, { timeZone: "UTC" }) });
}

function Progress({ s, i18n }: { s: PublicShipment; i18n: I18nBundle }) {
  const idx = Math.max(0, STEPS.indexOf(s.status as (typeof STEPS)[number]));
  const exception = s.status === "exception";
  return (
    <ol className="mt-4 grid grid-cols-4 gap-1 text-center text-xs" aria-label={i18n.t("public.track.progress")}>
      {STEPS.map((st, i) => {
        const done = !exception && i <= idx;
        return (
          <li key={st} className="flex flex-col items-center gap-1" aria-current={i === idx && !exception ? "step" : undefined}>
            {done ? <CheckCircle2 className="h-5 w-5 text-primary" aria-hidden /> : <Circle className="h-5 w-5 text-muted-foreground" aria-hidden />}
            <span className={done ? "font-medium" : "text-muted-foreground"}>{statusLabel(i18n.t, st)}</span>
          </li>
        );
      })}
    </ol>
  );
}

export default async function TrackPage({ params, searchParams }: Props) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const tr = await resolveTracking(token).catch(() => null);
  // Addressed to the buyer: their saved language first, then the org default.
  const i18n = await getShopI18n({ dataId: tr?.locale_hint.data_id ?? null, contactId: tr?.locale_hint.contact_id ?? null, lang: sp.lang });
  const { t } = i18n;
  if (!tr) {
    return (
      <PublicI18n i18n={i18n}>
        <main className="mx-auto flex min-h-screen max-w-xl flex-col items-center justify-center px-4 text-center">
          <h1 className="text-xl font-semibold">{t("public.track.invalidTitle")}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{t("public.track.invalidText")}</p>
        </main>
      </PublicI18n>
    );
  }
  const primary = hexToHslTriplet(tr.branding.primary_color);
  const list = new Intl.ListFormat(i18n.tag, { style: "short", type: "unit" });
  const destination = (s: PublicShipment) =>
    s.destination_address ? i18n.fmt.addressLines(s.destination_address).join(", ") || s.destination : s.destination;
  return (
    <PublicI18n i18n={i18n}>
      <main className="min-h-screen bg-background" style={primary ? ({ "--primary": primary } as React.CSSProperties) : undefined}>
        <header className="border-b border-border">
          <div className="mx-auto flex max-w-2xl items-center gap-3 px-4 py-3">
            {tr.branding.logo_url ? (
              <span
                role="img"
                aria-label={tr.shop_name}
                className="block h-8 w-24 bg-contain bg-no-repeat ltr:bg-left rtl:bg-right"
                style={{ backgroundImage: `url(${JSON.stringify(tr.branding.logo_url)})` }}
              />
            ) : (
              <Truck className="h-5 w-5 text-primary" aria-hidden />
            )}
            <span className="font-semibold">{tr.shop_name}</span>
          </div>
        </header>
        <div className="mx-auto max-w-2xl px-4 py-6 sm:py-8">
          <p className="text-sm text-muted-foreground">{t("public.track.label")}</p>
          <h1 className="break-words text-2xl font-semibold tracking-tight">{tr.order_number ? t("public.track.order", { number: tr.order_number }) : t("public.track.yourPackage")}</h1>
          {tr.shipments.length === 0 && <p className="mt-6 rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">{t("public.track.notShipped")}</p>}
          {tr.shipments.map((s) => {
            const label = statusLabel(t, s.status);
            const dest = destination(s);
            return (
              <section key={s.id} className="mt-6 rounded-xl border border-border bg-card p-4 sm:p-5" aria-label={t("public.track.shipment", { number: s.tracking_number ?? "" })}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary/60 px-3 py-1 text-sm font-semibold" role="status">
                      {s.is_return ? <RotateCcw className="h-4 w-4 text-primary" aria-hidden /> : s.status === "delivered" ? <PackageCheck className="h-4 w-4 text-primary" aria-hidden /> : <Truck className="h-4 w-4 text-primary" aria-hidden />}
                      {s.is_return ? t("public.track.return", { status: label }) : label}
                    </p>
                    <p className="mt-2 break-words text-sm text-muted-foreground">
                      {[s.carrier, s.service].filter(Boolean).join(" ")}
                      {s.tracking_number ? (
                        <>
                          {" · "}
                          <bdi dir="ltr">{s.tracking_number}</bdi>
                        </>
                      ) : null}
                      {dest ? ` · ${t("public.track.to", { destination: dest })}` : ""}
                    </p>
                  </div>
                  {s.tracking_url && (
                    <a href={s.tracking_url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1 rounded-md text-sm text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      {t("public.track.carrierPage")} <ExternalLink className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden />
                      <span className="sr-only">{t("public.track.opensNewTab")}</span>
                    </a>
                  )}
                </div>
                {!s.is_return && <Progress s={s} i18n={i18n} />}
                {s.can_download_label && (
                  <a href={`/api/track/${encodeURIComponent(token)}/label`} className="mt-4 inline-flex min-h-11 items-center rounded-md border border-border px-4 text-sm font-medium hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    {t("public.track.downloadLabel")}
                  </a>
                )}
                {s.items.length > 0 && <p className="mt-4 text-sm text-muted-foreground">{list.format(s.items.map((i) => t("public.shop.qtyTimesItem", { qty: i.qty, name: i.description })))}</p>}
                <h2 className="mb-3 mt-6 text-base font-semibold">{t("public.track.history")}</h2>
                {s.events.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("public.track.noScans")}</p>
                ) : (
                  <ol className="space-y-3 border-s border-border ps-4">
                    {[...s.events].reverse().map((e, i) => (
                      <li key={`${e.occurred_at}-${i}`} className="relative text-sm leading-relaxed">
                        <span className="absolute -start-[21px] top-1.5 h-2 w-2 rounded-full bg-primary" aria-hidden />
                        <p className="font-medium">{e.description ?? statusLabel(t, e.status)}</p>
                        <p className="text-sm text-muted-foreground">
                          {when(i18n, e.occurred_at)}
                          {e.location ? ` · ${e.location}` : ""}
                        </p>
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            );
          })}
          {tr.branding.support_email && (
            <p className="mt-8 text-xs text-muted-foreground">
              {t("public.shop.questions")}{" "}
              <a className="underline underline-offset-4" href={`mailto:${tr.branding.support_email}`}>
                {t("public.shop.emailBrand", { brand: tr.shop_name })}
              </a>
            </p>
          )}
        </div>
      </main>
    </PublicI18n>
  );
}
