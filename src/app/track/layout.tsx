import type { Metadata } from "next";
import { LanguageSwitcher } from "@/components/i18n/language-switcher";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getLayoutI18n } from "@/lib/i18n/document";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getLayoutI18n();
  return { title: t("public.chrome.trackTitle"), robots: { index: false, follow: false } };
}

/** Parcel tracking: the page draws its own branded header; this sets the language and adds the switcher. */
export default async function TrackLayout({ children }: { children: React.ReactNode }) {
  const i18n = await getLayoutI18n();
  return (
    <PublicI18n i18n={i18n}>
      <div className="mx-auto flex w-full max-w-xl justify-end px-4 pt-3">
        <LanguageSwitcher />
      </div>
      {children}
    </PublicI18n>
  );
}
