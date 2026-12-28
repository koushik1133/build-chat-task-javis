import Link from "next/link";
import { getPublicT } from "@/lib/i18n/public-server";
import { PublicI18n } from "@/components/i18n/public-i18n";

/* Rendered outside the reviews layout, so it sets its own surface and text tokens (works in light and dark). */
export default async function ReviewsNotFound() {
  const i18n = await getPublicT();
  const { t } = i18n;
  return (
    <PublicI18n i18n={i18n}>
      <main className="flex min-h-dvh flex-col items-center justify-center bg-background px-4 text-center text-foreground">
        <h1 className="text-xl font-semibold">{t("public.reviews.notFoundTitle")}</h1>
        <p className="mt-2 max-w-sm text-sm text-muted-foreground">{t("public.reviews.notFoundText")}</p>
        <Link href="/" className="mt-4 inline-flex min-h-11 items-center rounded-md border border-border px-4 text-sm font-medium hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{t("public.reviews.goHome")}</Link>
      </main>
    </PublicI18n>
  );
}
