"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PublicShell } from "@/components/billing/shared";
import { publicRequest, useDocI18n } from "@/components/billing/public-doc";
import { docErrorMessage, docMoney, PublicApiError } from "@/lib/billing/doc-view";
import { useFormat } from "@/components/i18n/provider";

interface Deposit { business: string; label: string; amount_minor: number; currency: string; refundable: boolean; cutoff_hours: number; status: "pending" | "paid" | "closed"; simulated: boolean; can_pay: boolean }

export function DepositClient({ token }: { token: string }) {
  const { t, tag } = useDocI18n();
  const fmt = useFormat();
  const [d, setD] = useState<Deposit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setD((await publicRequest<{ deposit: Deposit }>(`/api/p/deposit/${token}`)).deposit);
    } catch (e) {
      setError(e instanceof PublicApiError && e.code === "not_found" ? t("public.doc.linkInvalidOrExpired") : docErrorMessage(e, t, "public.deposit.failed"));
    }
  }, [token, t]);
  useEffect(() => { void load(); }, [load]);

  async function pay(outcome?: "success" | "failure") {
    setBusy(true);
    setError(null);
    try {
      const r = await publicRequest<{ url?: string; deposit?: Deposit }>(`/api/p/deposit/${token}`, { json: outcome ? { outcome } : {} });
      if (r.url) {
        window.location.href = r.url;
        return;
      }
      if (r.deposit) setD(r.deposit);
      if (outcome === "failure") setError(t("public.deposit.failed"));
    } catch (e) {
      setError(e instanceof PublicApiError && e.code === "not_payable" ? t("public.deposit.unavailable") : docErrorMessage(e, t, "public.deposit.failed"));
    }
    setBusy(false);
  }

  if (!d) {
    return (
      <PublicShell title={t("public.deposit.title")}>
        {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : <div role="status" className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> {t("public.doc.loading")}</div>}
      </PublicShell>
    );
  }
  return (
    <PublicShell business={d.business} title={t("public.deposit.for", { label: d.label })}>
      <div className="rounded-lg border border-border p-5" aria-live="polite" aria-busy={busy || undefined}>
        <p className="text-3xl font-semibold tabular-nums">{docMoney(d.amount_minor, d.currency, tag)}</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {!d.refundable ? t("public.deposit.notRefundable") : d.cutoff_hours > 0 ? t("public.deposit.refundableUntil", { hours: fmt.number(d.cutoff_hours) }) : t("public.deposit.refundable")}
        </p>
        {d.status === "paid" ? (
          <p role="status" className="mt-5 flex items-start gap-2 text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden /> {t("public.deposit.paid")}</p>
        ) : d.status === "closed" ? (
          <p role="status" className="mt-5 text-sm">{t("public.deposit.unavailable")}</p>
        ) : !d.can_pay ? (
          <p role="status" className="mt-5 text-sm">{t("public.pay.unavailable")}</p>
        ) : d.simulated ? (
          <div className="mt-6 space-y-2">
            <p className="text-xs text-muted-foreground">{t("public.doc.simulatedNote")}</p>
            <div className="flex flex-wrap gap-2">
              <Button touch disabled={busy} onClick={() => void pay("success")}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} {t("public.deposit.pay")}</Button>
              <Button touch variant="outline" disabled={busy} onClick={() => void pay("failure")}>{t("public.doc.simulateFailure")}</Button>
            </div>
          </div>
        ) : (
          <Button touch className="mt-6" disabled={busy} onClick={() => void pay()}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} {t("public.deposit.pay")}</Button>
        )}
        {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
      </div>
    </PublicShell>
  );
}
