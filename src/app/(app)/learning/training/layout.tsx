import { I18nProvider } from "@/components/i18n/provider";
import { getMessages } from "@/lib/i18n";
import { getOrgSettings } from "@/lib/org-settings";
import { getRequestLocale } from "@/lib/i18n/server";
import { getServerSession } from "@/lib/supabase/server";
import { resolveDataId } from "@/lib/auth/session-scope";

/** The lesson player is shared with the customer portal, so this view also needs the `public.*` strings. */
export default async function TrainingLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession();
  const dataId = session ? await resolveDataId(session.user.id) : null;
  const [locale, settings] = await Promise.all([getRequestLocale(dataId), dataId ? getOrgSettings(dataId).catch(() => null) : null]);
  return (
    <I18nProvider locale={locale} messages={{ ...getMessages(locale, "app"), ...getMessages(locale, "public") }} currency={settings?.currency} timezone={settings?.timezone}>
      {children}
    </I18nProvider>
  );
}
