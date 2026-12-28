import Link from "next/link";
import { getLayoutI18n } from "@/lib/i18n/document";

export default async function LearnNotFound() {
  const { t } = await getLayoutI18n();
  return (
    <div className="mx-auto max-w-lg px-4 py-20 text-center">
      <h1 className="text-xl font-semibold">{t("public.learn.notFoundTitle")}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{t("public.learn.notFoundText")}</p>
      <Link href="/" className="mt-4 inline-flex min-h-11 items-center text-sm text-primary underline-offset-4 hover:underline">{t("public.learn.goHome")}</Link>
    </div>
  );
}
