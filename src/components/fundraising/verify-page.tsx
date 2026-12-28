"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useLocale, useT } from "@/components/i18n/provider";
import { LocalizedError, localizedMessage, publicErrorText } from "@/components/i18n/public-error";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";

/** Owner confirmation of a supporter page (token from the emailed link). */
export function VerifyPage({ org, campaign, page, token, title }: { org: string; campaign: string; page: string; token: string; title: string }) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/give/${encodeURIComponent(org)}/${encodeURIComponent(campaign)}/pages/${encodeURIComponent(page)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
      const data = (await res.json().catch(() => null)) as { error?: string; detail?: unknown } | null;
      if (!res.ok) throw new LocalizedError(publicErrorText(t, locale, res.status, data, {}, "public.give.verify.invalid"));
      router.replace(`/give/${org}/${campaign}/p/${page}`);
      router.refresh();
    } catch (err) {
      setError(localizedMessage(err, t("public.common.somethingWrong")));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4 rounded-lg border border-border p-6">
      <h1 className="text-xl font-semibold">{t("public.give.verify.title", { title })}</h1>
      <p className="text-sm text-muted-foreground">{t("public.give.verify.text")}</p>
      {error && <Banner tone="error">{error}</Banner>}
      <Button touch onClick={() => void confirm()} disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} {t("public.give.verify.publish")}</Button>
    </div>
  );
}
