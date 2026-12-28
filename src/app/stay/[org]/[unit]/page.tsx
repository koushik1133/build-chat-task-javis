import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { UnitAbout, unitFacts, UnitPhotos } from "@/components/property/public-unit";
import { getLayoutI18n } from "@/lib/i18n/document";
import { publicUnit } from "@/lib/property/public";
import { addDays, todayIn } from "@/lib/property/pure";
import { unavailableNights } from "@/lib/property/stays";
import { getUnitBySlug, resolveOrg } from "@/lib/property/store";
import { BookForm } from "./book-form";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ org: string; unit: string }> };

async function load(params: Props["params"]) {
  const { org, unit } = await params;
  const o = await resolveOrg(org).catch(() => null);
  const u = o ? await getUnitBySlug(o.dataId, unit).catch(() => null) : null;
  return o && u && u.stays_enabled ? { o, u, unit: await publicUnit(o.dataId, u) } : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const found = await load(params);
  const { t } = await getLayoutI18n(found?.o.dataId);
  return { title: found ? `${found.unit.property_name}, ${found.unit.name}` : t("public.stay.notFoundTitle") };
}

export default async function StayPage({ params }: Props) {
  const found = await load(params);
  if (!found) notFound();
  const { o, u, unit } = found;
  const today = todayIn(u.timezone);
  const to = addDays(today, 62);
  const [{ t, fmt }, taken] = await Promise.all([getLayoutI18n(o.dataId), unavailableNights(o.dataId, u.id, today, to)]);
  const policy = `public.stay.policy.${u.cancellation_policy}` as const;
  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-8 sm:px-6">
      <Link href={`/stay/${encodeURIComponent(o.slug)}`} className="inline-flex min-h-11 items-center gap-1 rounded text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><ArrowLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden /> {t("public.stay.back")}</Link>
      <UnitPhotos unit={unit} />
      <div className="grid gap-8 lg:grid-cols-[1fr_24rem]">
        <div className="min-w-0 space-y-6">
          <header>
            <h1 className="text-2xl font-semibold tracking-tight"><bdi>{unit.property_name}</bdi>, <bdi>{unit.name}</bdi></h1>
            <p className="mt-1 text-muted-foreground">{[...unitFacts(unit, t), t("public.stay.guestsMax", { n: unit.max_guests })].join(" · ")}</p>
            <p className="mt-3 text-xl font-semibold">{t("public.stay.from", { amount: fmt.money(unit.nightly_minor, unit.currency) })}</p>
            {unit.nightly_with_tax_minor && <p className="text-sm font-medium">{t("public.common.withTax", { total: fmt.money(unit.nightly_with_tax_minor, unit.currency) })}</p>}
            <p className="text-sm text-muted-foreground">{t("public.stay.times", { arrive: unit.checkin_time, leave: unit.checkout_time })}</p>
          </header>
          <UnitAbout unit={unit} t={t} />
          <section aria-labelledby="pol-h"><h2 id="pol-h" className="mb-1 font-semibold">{t("public.stay.policyTitle")}</h2><p className="text-sm text-muted-foreground">{t(policy)}</p></section>
        </div>
        <BookForm org={o.slug} unit={unit.slug} today={today} maxGuests={unit.max_guests} minNights={unit.min_nights} policy={t(policy)} initial={{ from: today, to, taken: [...taken] }} />
      </div>
    </div>
  );
}
