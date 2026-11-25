"use client";

import { useCallback, useEffect, useState } from "react";
import { CreditCard, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PublicShell } from "@/components/billing/shared";
import { publicRequest, useDocI18n } from "@/components/billing/public-doc";
import { docErrorMessage, docMoney, PublicApiError } from "@/lib/billing/doc-view";
import { cardReasonKey } from "@/lib/payments/reason-keys";

interface Card { business: string; status: "requested" | "active" | "removed"; label: string | null; currency: string; max_charge_minor: number; charged_minor: number; consent_text: string | null; simulated: boolean; can_save: boolean; save_reason: string | null }

/** `setup` is set when the customer comes back from the payment provider's page. */
export function CardClient({ token, setup }: { token: string; setup: string | null }) {
  const { t, tag, locale } = useDocI18n();
  const [c, setC] = useState<Card | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [agreed, setAgreed] = useState(false);

  const load = useCallback(async () => {
    try {
      setC((await publicRequest<{ card: Card }>(`/api/p/card/${token}?lang=${locale}`)).card);
    } catch (e) {
      setError(e instanceof PublicApiError && e.code === "not_found" ? t("public.doc.linkInvalidOrExpired") : docErrorMessage(e, t, "public.deposit.failed"));
    }
  }, [token, locale, t]);
  useEffect(() => { void load(); }, [load]);

  const [confirming, setConfirming] = useState(Boolean(setup));
  useEffect(() => {
    if (!setup) return;
    let stop = false;
    let tries = 0;
    const ask = async (): Promise<void> => {
      try {
        const r = await publicRequest<{ card: Card; setup: "completed" | "pending" | "failed" }>(`/api/p/card/${token}`, { json: { action: "finish", setup } });
        if (stop) return;
        setC(r.card);
        if (r.setup === "pending" && ++tries < 12) {
          window.setTimeout(() => void ask(), 5_000);
          return;
        }
        if (r.setup !== "completed") setError(t(r.setup === "failed" ? "public.card.notSaved" : "public.card.confirming"));
      } catch (e) {
        if (!stop) setError(docErrorMessage(e, t, "public.card.notSaved"));
      }
      if (!stop) setConfirming(false);
    };
    void ask();
    return () => { stop = true; };
  }, [setup, token, t]);

  async function act(json: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const r = await publicRequest<{ card: Card; url?: string | null }>(`/api/p/card/${token}`, { json });
      setC(r.card);
      if (r.url) {
        window.location.href = r.url;
        return;
      }
    } catch (e) {
      setError(docErrorMessage(e, t, "public.deposit.failed"));
    } finally {
      setBusy(false);
    }
  }

  if (!c) {
    return (
      <PublicShell title={t("public.card.title")}>
        {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : <div role="status" className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> {t("public.doc.loading")}</div>}
      </PublicShell>
    );
  }
  return (
    <PublicShell business={c.business} title={t("public.card.title")}>
      <div className="rounded-lg border border-border p-5" aria-live="polite" aria-busy={busy || undefined}>
        {c.status === "requested" && confirming ? (
          <p role="status" className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> {t("public.card.confirming")}</p>
        ) : c.status === "requested" && !c.can_save ? (
          <p role="status" className="text-sm">{t(cardReasonKey(c.save_reason))}</p>
        ) : c.status === "requested" ? (
          <div className="space-y-4">
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
              <span>{c.consent_text}</span>
            </label>
            <p className="text-xs text-muted-foreground">{t(c.simulated ? "public.doc.simulatedNote" : "public.card.nextPage")}</p>
            <div className="flex flex-wrap gap-2">
              <Button touch disabled={!agreed || busy} onClick={() => void act({ action: "save", consent: true, lang: locale, ...(c.simulated ? { simulate: "ok" } : {}) })}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <CreditCard className="h-4 w-4" aria-hidden />} {t("public.card.save")}
              </Button>
              {c.simulated && <Button touch variant="outline" disabled={!agreed || busy} onClick={() => void act({ action: "save", consent: true, lang: locale, simulate: "decline" })}>{t("public.portal.membership.saveDecliningCard")}</Button>}
            </div>
          </div>
        ) : c.status === "active" ? (
          <div className="space-y-3 text-sm">
            <p role="status" className="font-medium">{t("public.card.saved")}</p>
            <p className="text-muted-foreground">{c.consent_text}</p>
            {c.charged_minor > 0 && <p>{t("public.card.charged", { amount: docMoney(c.charged_minor, c.currency, tag) })}</p>}
            <Button touch variant="outline" disabled={busy} onClick={() => void act({ action: "remove" })}>{t("public.card.remove")}</Button>
          </div>
        ) : (
          <p role="status" className="text-sm">{t("public.doc.linkInvalidOrExpired")}</p>
        )}
        {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
      </div>
    </PublicShell>
  );
}
