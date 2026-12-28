import type { Metadata } from "next";
import { WifiOff } from "lucide-react";
import { KERNELHUB_NAME } from "@/lib/brand";
import { getPublicT } from "@/lib/i18n/public-server";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { RetryButton } from "./retry-button";

type Props = { searchParams: Promise<{ lang?: string | string[] }> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const { t } = await getPublicT({ lang: (await searchParams).lang });
  return { title: `${t("public.offline.title")} · ${KERNELHUB_NAME}`, robots: { index: false, follow: false } };
}

/**
 * Served by the service worker when a navigation fails without a network.
 * Rendered in the locale of the request that precached it (cookie / Accept-Language).
 */
export default async function OfflinePage({ searchParams }: Props) {
  const i18n = await getPublicT({ lang: (await searchParams).lang });
  const { t } = i18n;
  return (
    <PublicI18n i18n={i18n}>
      <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-12 text-foreground">
        <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-6 text-center shadow-sm">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-accent text-accent-foreground">
            <WifiOff className="h-6 w-6" aria-hidden />
          </div>
          <h1 className="text-lg font-semibold tracking-tight">{t("public.offline.heading")}</h1>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{t("public.offline.text", { brand: KERNELHUB_NAME })}</p>
          <RetryButton />
        </div>
      </main>
    </PublicI18n>
  );
}
