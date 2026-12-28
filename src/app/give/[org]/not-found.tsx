import Link from "next/link";
import { getLayoutI18n } from "@/lib/i18n/document";

export default async function GiveNotFound() {
  const { t } = await getLayoutI18n();
  return (
    <div className="mx-auto w-full max-w-xl px-4 py-16 text-center sm:px-6">
      <h1 className="text-xl font-semibold">{t("public.give.notFoundTitle")}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{t("public.give.notFoundText")}</p>
      <Link href="/" className="mt-6 inline-block text-sm underline underline-offset-4">{t("public.give.goHome")}</Link>
    </div>
  );
}
