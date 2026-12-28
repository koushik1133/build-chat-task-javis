import type { Metadata } from "next";
import { brandingToCssVars, DEFAULT_BRANDING, getCustomerBranding } from "@/lib/branding";
import { PublicBrandHeader } from "@/components/branding/public-brand-header";
import { surveyOrgId } from "@/lib/engagement/surveys";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getLayoutI18n } from "@/lib/i18n/document";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getLayoutI18n();
  return { title: t("public.chrome.feedbackTitle"), robots: { index: false, follow: false } };
}
export const dynamic = "force-dynamic";

/** Public survey pages: no app shell, branded per org (resolved from the signed link). */
export default async function SurveyLayout({ children, params }: { children: React.ReactNode; params: Promise<{ token: string }> }) {
  const { token } = await params;
  const dataId = await surveyOrgId(token).catch(() => null);
  const branding = dataId ? await getCustomerBranding(dataId).catch(() => DEFAULT_BRANDING) : DEFAULT_BRANDING;
  const vars = brandingToCssVars(branding) as React.CSSProperties;
  const i18n = await getLayoutI18n(dataId);
  return (
    <PublicI18n i18n={i18n} style={vars} className="flex min-h-dvh flex-col bg-background text-foreground">
      <PublicBrandHeader branding={branding} subtitle={i18n.t("public.chrome.feedback")} />
      <main id="main" className="mx-auto w-full max-w-xl flex-1 px-4 py-6 sm:px-6 sm:py-10">
        {children}
      </main>
    </PublicI18n>
  );
}
