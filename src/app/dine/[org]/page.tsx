import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DEFAULT_BRANDING, getBranding } from "@/lib/branding";
import { resolveOrgBySlug } from "@/lib/memberships/plans";
import { getLayoutI18n } from "@/lib/i18n/document";
import { getContext, restaurantAvailable } from "@/lib/restaurant/db";
import { publicInfo } from "@/lib/restaurant/public";
import { localMoment } from "@/lib/restaurant/pure";
import { BookingForm } from "./booking-form";

// Rendering mode: dynamic (per-workspace rules, live times).
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ org: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { org: slug } = await params;
  const org = await resolveOrgBySlug(slug);
  const { t } = await getLayoutI18n(org?.dataId);
  if (!org) return { title: t("public.dine.notFoundTitle") };
  const brand = (await getBranding(org.dataId).catch(() => null))?.brand_name;
  const name = brand && brand !== DEFAULT_BRANDING.brand_name ? brand : org.name;
  return { title: t("public.dine.metaTitle", { org: name }) };
}

export default async function DinePage({ params }: Props) {
  const { org: slug } = await params;
  const org = await resolveOrgBySlug(slug);
  if (!org || !(await restaurantAvailable())) notFound();
  const [ctx, { t }] = await Promise.all([getContext(org.dataId), getLayoutI18n(org.dataId)]);
  const info = publicInfo(ctx);
  const email = info.open ? null : (await getBranding(org.dataId).catch(() => null))?.support_email;
  const now = new Date();
  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold">{t("public.dine.heading")}</h1>
      {info.intro && <p className="mt-2 whitespace-pre-line text-sm text-muted-foreground" dir="auto">{info.intro}</p>}
      {info.open ? (
        <BookingForm org={slug} info={info} today={localMoment(now, ctx.timezone).ymd} lastDay={localMoment(new Date(now.getTime() + info.max_days_ahead * 86_400_000), ctx.timezone).ymd} />
      ) : (
        <div className="mt-6 rounded-lg border border-border p-6 text-center text-sm">
          <p>{t("public.dine.closed")}</p>
          {email && <a href={`mailto:${email}`} className="mt-2 inline-block underline underline-offset-4 [overflow-wrap:anywhere]" dir="ltr">{email}</a>}
        </div>
      )}
    </div>
  );
}
