import type { Metadata } from "next";
import { PropertyPublicShell } from "@/components/property/public-shell";
import { namedBranding } from "@/components/branding/named-branding";
import { DEFAULT_BRANDING, getBranding } from "@/lib/branding";
import { getLayoutI18n } from "@/lib/i18n/document";
import { resolveOrg } from "@/lib/property/store";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getLayoutI18n();
  return { title: t("public.stay.title") };
}

/** Branded per organisation, no sign-in. Unknown slugs use default branding; the page itself answers 404. */
export default async function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ org: string }> }) {
  const o = await resolveOrg((await params).org).catch(() => null);
  const [branding, i18n] = await Promise.all([o ? getBranding(o.dataId) : DEFAULT_BRANDING, getLayoutI18n(o?.dataId)]);
  return <PropertyPublicShell branding={namedBranding(branding, o?.name)} i18n={i18n} subtitle={i18n.t("public.stay.title")}>{children}</PropertyPublicShell>;
}
