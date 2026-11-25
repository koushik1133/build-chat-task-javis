"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Loader2, MailX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/input";
import { Banner } from "@/components/ui/feedback";
import { useT } from "@/components/i18n/provider";

interface Info {
  business: string | null;
  channel: "email" | "sms";
  already_unsubscribed: boolean;
}

/**
 * Public one-click unsubscribe card. No auth, no app shell; a bad token renders a calm explanation.
 * Rendered by src/app/u/[token]/page.tsx inside the recipient's language.
 */
export function UnsubscribeCard({ token }: { token: string }) {
  const t = useT();
  const [info, setInfo] = useState<Info | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "invalid" | "busy" | "done" | "error">("loading");
  const [all, setAll] = useState(false);
  const [rateLimited, setRateLimited] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/t/u/${encodeURIComponent(token)}`, { cache: "no-store" });
      if (!res.ok) {
        setState("invalid");
        return;
      }
      const d = (await res.json()) as Info;
      setInfo(d);
      setState(d.already_unsubscribed ? "done" : "ready");
    } catch {
      setState("invalid");
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);

  async function confirm() {
    setState("busy");
    setRateLimited(false);
    try {
      const res = await fetch(`/api/t/u/${encodeURIComponent(token)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ all }) });
      setRateLimited(res.status === 429);
      setState(res.ok ? "done" : "error");
    } catch {
      setState("error");
    }
  }

  const sms = info?.channel === "sms";
  const stopText = info?.business
    ? t(sms ? "public.unsubscribe.stopSmsBusiness" : "public.unsubscribe.stopEmailBusiness", { business: info.business })
    : t(sms ? "public.unsubscribe.stopSms" : "public.unsubscribe.stopEmail");
  const spinner = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;

  return (
    <main id="main" className="min-h-dvh bg-background text-foreground">
      <div className="mx-auto w-full max-w-md px-4 py-12 sm:py-20">
        <div className="rounded-xl border border-border bg-card p-6 shadow-sm" aria-busy={state === "loading" || state === "busy" || undefined}>
          <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-full bg-secondary text-muted-foreground" aria-hidden>
            {state === "done" ? <CheckCircle2 className="h-5 w-5 text-emerald-700 dark:text-emerald-300" /> : <MailX className="h-5 w-5" />}
          </div>
          {state === "loading" && (
            <p role="status" aria-live="polite" className="flex items-center gap-2 text-sm text-muted-foreground">
              {spinner} {t("public.unsubscribe.checking")}
            </p>
          )}
          {state === "invalid" && (
            <>
              <h1 className="text-lg font-semibold">{t("public.unsubscribe.invalidTitle")}</h1>
              <p className="mt-2 text-pretty text-sm text-muted-foreground">{t("public.unsubscribe.invalidText")}</p>
            </>
          )}
          {(state === "ready" || state === "busy" || state === "error") && (
            <>
              <h1 className="text-lg font-semibold">{t(sms ? "public.unsubscribe.titleSms" : "public.unsubscribe.titleEmail")}</h1>
              <p className="mt-2 text-pretty text-sm text-muted-foreground">
                {stopText} {t("public.unsubscribe.serviceNotAffected")}
              </p>
              <div className="mt-4">
                <Checkbox label={t("public.unsubscribe.allChannels")} checked={all} onChange={(e) => setAll(e.target.checked)} disabled={state === "busy"} />
              </div>
              {state === "error" && (
                <Banner tone="error" className="mb-0 mt-4">
                  {rateLimited ? t("public.common.tooManyRequests") : t("public.unsubscribe.saveFailed")}
                </Banner>
              )}
              <div className="mt-5">
                <Button type="button" touch className="w-full sm:w-auto" onClick={confirm} disabled={state === "busy"} aria-busy={state === "busy" || undefined}>
                  {state === "busy" ? spinner : null}
                  {state === "busy" ? t("public.unsubscribe.updating") : t("public.unsubscribe.button")}
                </Button>
              </div>
            </>
          )}
          {state === "done" && (
            <div role="status" aria-live="polite">
              <h1 className="text-lg font-semibold">{t("public.unsubscribe.doneTitle")}</h1>
              <p className="mt-2 text-pretty text-sm text-muted-foreground">
                {info?.business ? t("public.unsubscribe.doneTextBusiness", { business: info.business }) : t("public.unsubscribe.doneText")}
              </p>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
