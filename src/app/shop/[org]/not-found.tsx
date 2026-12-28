import Link from "next/link";
import { Store } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { getPublicT } from "@/lib/i18n/public-server";

/** The shop is unknown or switched off, so there is no org locale: `?lang=` → cookie → Accept-Language. */
export default async function ShopNotFound() {
  const i18n = await getPublicT();
  const { t } = i18n;
  return (
    <PublicI18n i18n={i18n}>
      <div className="mx-auto flex w-full max-w-md flex-col items-center px-4 py-16 text-center sm:py-24">
        <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-secondary text-muted-foreground" aria-hidden>
          <Store className="h-6 w-6" />
        </span>
        <h1 className="text-balance text-xl font-semibold tracking-tight">{t("public.shop.notFound.title")}</h1>
        <p className="mt-2 text-pretty text-sm text-muted-foreground">{t("public.shop.notFound.text")}</p>
        <Button asChild variant="outline" touch className="mt-6">
          <Link href="/">{t("public.shop.notFound.home")}</Link>
        </Button>
      </div>
    </PublicI18n>
  );
}
