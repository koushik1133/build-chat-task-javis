import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { UnitGrid } from "@/components/property/public-unit";
import { getLayoutI18n } from "@/lib/i18n/document";
import { listStayUnits } from "@/lib/property/public";
import { resolveOrg } from "@/lib/property/store";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ org: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const o = await resolveOrg((await params).org).catch(() => null);
  const { t } = await getLayoutI18n(o?.dataId);
  return { title: o ? t("public.stay.metaTitle", { org: o.name }) : t("public.stay.title") };
}

/** Bookable places of an organisation. */
export default async function StaysPage({ params }: Props) {
  const o = await resolveOrg((await params).org).catch(() => null);
  if (!o) notFound();
  const [units, { t, fmt }] = await Promise.all([listStayUnits(o.dataId), getLayoutI18n(o.dataId)]);
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight">{t("public.stay.title")}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{o.name}</p>
      {units.length === 0 ? <p className="mt-10 rounded-lg border border-dashed border-border p-10 text-center font-medium">{t("public.stay.empty")}</p> : <UnitGrid units={units} base={`/stay/${encodeURIComponent(o.slug)}`} t={t} price={(u) => `${t("public.stay.from", { amount: fmt.money(u.nightly_minor, u.currency) })}${u.nightly_with_tax_minor ? ` (${t("public.common.withTax", { total: fmt.money(u.nightly_with_tax_minor, u.currency) })})` : ""}`} />}
    </div>
  );
}
