import Link from "next/link";
import { getPublicT } from "@/lib/i18n/public-server";
import { PublicI18n } from "@/components/i18n/public-i18n";

export default async function HelpNotFound() {
  const i18n = await getPublicT();
  const { t } = i18n;
  return (
    <PublicI18n i18n={i18n} className="mx-auto max-w-lg px-4 py-20 text-center">
      <h1 className="text-xl font-semibold">{t("public.help.notFoundTitle")}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{t("public.help.notFoundText")}</p>
      <Link href="/" className="mt-6 inline-flex min-h-11 items-center rounded text-xs text-primary underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{t("public.help.goHome")}</Link>
    </PublicI18n>
  );
}
