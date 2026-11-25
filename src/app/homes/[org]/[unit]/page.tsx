import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { UnitAbout, unitFacts, UnitPhotos } from "@/components/property/public-unit";
import { getLayoutI18n } from "@/lib/i18n/document";
import { publicUnit } from "@/lib/property/public";
import { ymd } from "@/lib/property/pure";
import { getUnitBySlug, resolveOrg } from "@/lib/property/store";
import { ApplyForm } from "./apply-form";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ org: string; unit: string }> };

async function load(params: Props["params"]) {
  const { org, unit } = await params;
  const o = await resolveOrg(org).catch(() => null);
  const u = o ? await getUnitBySlug(o.dataId, unit).catch(() => null) : null;
  return o && u && u.listed ? { o, unit: await publicUnit(o.dataId, u) } : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const found = await load(params);
  const { t } = await getLayoutI18n(found?.o.dataId);
  return { title: found ? `${found.unit.property_name}, ${found.unit.name}` : t("public.home.notFoundTitle") };
}

export default async function HomePage({ params }: Props) {
  const found = await load(params);
  if (!found) notFound();
  const { o, unit: u } = found;
  const { t, fmt } = await getLayoutI18n(o.dataId);
  const later = u.available_from && u.available_from > ymd(new Date());
  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-8 sm:px-6">
      <Link href={`/homes/${encodeURIComponent(o.slug)}`} className="inline-flex min-h-11 items-center gap-1 rounded text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><ArrowLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden /> {t("public.home.back")}</Link>
      <UnitPhotos unit={u} />
      <div className="grid gap-8 lg:grid-cols-[1fr_24rem]">
        <div className="min-w-0 space-y-6">
          <header>
            <h1 className="text-2xl font-semibold tracking-tight"><bdi>{u.property_name}</bdi>, <bdi>{u.name}</bdi></h1>
            <p className="mt-1 text-muted-foreground">{unitFacts(u, t).join(" · ")}</p>
            <p className="mt-3 text-xl font-semibold">{t("public.home.rent", { amount: fmt.money(u.rent_minor, u.currency) })}</p>
            <p className="text-sm text-muted-foreground">{[u.deposit_minor > 0 ? t("public.home.deposit", { amount: fmt.money(u.deposit_minor, u.currency) }) : null, later ? t("public.home.availableFrom", { date: fmt.date(`${u.available_from}T00:00:00Z`, { dateStyle: "long", timeZone: "UTC" }) }) : t("public.home.availableNow")].filter(Boolean).join(" · ")}</p>
          </header>
          <UnitAbout unit={u} t={t} />
        </div>
        <ApplyForm org={o.slug} unit={u.slug} currency={u.currency} />
      </div>
    </div>
  );
}
