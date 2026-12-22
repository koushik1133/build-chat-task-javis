import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getServerSession, getSessionGate } from "@/lib/supabase/server";
import { TWO_STEP_PATH } from "@/lib/security/two-step-policy";
import { resolveDataId } from "@/lib/auth/session-scope";
import { AppShell } from "@/components/app-shell";
import { buildChannelNav } from "@/lib/nav/channel-nav";
import { CommandPalette } from "@/components/command-palette";
import { FeatureRequestButton } from "@/components/feature-request-button";
import { I18nProvider } from "@/components/i18n/provider";
import { DocumentLang } from "@/components/i18n/document-lang";
import { htmlLangProps } from "@/lib/i18n/core";
import { getMessages } from "@/lib/i18n";
import { signedInPublicStrings } from "@/components/i18n/signed-in-public";
import { getRequestLocale } from "@/lib/i18n/server";
import { getOrgSettings } from "@/lib/org-settings";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession();
  if (!session) {
    const pathname = (await headers()).get("x-pathname") ?? "/chat";
    const gate = await getSessionGate();
    if (gate === "challenge") redirect(`${TWO_STEP_PATH}?next=${encodeURIComponent(pathname)}`);
    // Signed out from another device: clear this browser's cookies too.
    if (gate === "revoked") redirect("/login?signed_out=1");
    redirect(`/login?next=${encodeURIComponent(pathname)}`);
  }

  const email = session.user.email ?? "(no email)";

  // Server-rendered so the CHANNELS group is present in the first paint.
  const dataId = await resolveDataId(session.user.id);
  const [channels, locale, orgSettings] = await Promise.all([
    buildChannelNav(dataId),
    getRequestLocale(dataId),
    getOrgSettings(dataId).catch(() => ({ locale: "en" as const, currency: "USD", timezone: "UTC" })),
  ]);

  const langProps = htmlLangProps(locale);

  return (
    <I18nProvider locale={locale} messages={{ ...signedInPublicStrings, ...getMessages(locale) }} currency={orgSettings.currency} timezone={orgSettings.timezone}>
      <DocumentLang {...langProps} />
      <div {...langProps} className="contents">
        <AppShell userEmail={email} channels={channels} viewerId={session.user.id} workspaceId={dataId}>
          {children}
        </AppShell>
        <CommandPalette />
        <FeatureRequestButton />
      </div>
    </I18nProvider>
  );
}
