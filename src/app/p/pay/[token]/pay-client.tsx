"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, CheckCircle2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PublicShell, StatusPill } from "@/components/billing/shared";
import { publicRequest, useDocI18n } from "@/components/billing/public-doc";
import { docErrorMessage, docMoney, PublicApiError } from "@/lib/billing/doc-view";

interface PayInfo {
  invoice: { number: string; status: string; business: string; currency: string; total_minor: number; paid_minor: number; items?: Array<{ description: string; qty: number }> };
  provider: string | null;
  simulated: boolean;
  can_pay: boolean;
  /** A card charge on this invoice is still being checked. */
  checking: boolean;
  outstanding_minor: number;
}

/** `returned` is `?outcome=` when coming back from a real provider ("success" | "cancel"). */
export function PayClient({ token, returned }: { token: string; returned: string | null }) {
  const { t, tag } = useDocI18n();
  const [info, setInfo] = useState<PayInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<"success" | "failure" | null>(null);

  const load = useCallback(async () => {
    try {
      setInfo(await publicRequest<PayInfo>(`/api/p/pay/${token}`));
    } catch (e) {
      setError(
        e instanceof PublicApiError && e.code === "not_found"
          ? t("public.pay.linkInvalid")
          : e instanceof PublicApiError && e.code === "rate_limited"
            ? t("public.doc.err.rateLimited")
            : t("public.pay.loadError")
      );
    }
  }, [token, t]);
  useEffect(() => { void load(); }, [load]);

  async function simulate(outcome: "success" | "failure") {
    setBusy(true); setError(null);
    try {
      await publicRequest(`/api/p/pay/${token}`, { json: { outcome } });
      setResult(outcome);
      await load();
    } catch (e) { setError(docErrorMessage(e, t, "public.doc.paymentFailed")); }
    finally { setBusy(false); }
  }

  async function checkout() {
    setBusy(true); setError(null);
    try {
      window.location.href = (await publicRequest<{ url: string }>(`/api/p/pay/${token}`, { json: { action: "checkout" } })).url;
    } catch (e) { setError(docErrorMessage(e, t, "public.doc.paymentFailed")); setBusy(false); await load(); }
  }

  // Back from the provider: the payment shows up once its confirmation arrives.
  const waiting = returned === "success" && info !== null && info.outstanding_minor > 0 && info.invoice.status !== "paid";
  useEffect(() => {
    if (!waiting) return;
    const id = window.setInterval(() => void load(), 5_000);
    return () => window.clearInterval(id);
  }, [waiting, load]);

  if (error && !info) return <PublicShell title={t("public.pay.title")}><p role="alert" className="text-sm text-red-600">{error}</p></PublicShell>;
  if (!info) return <PublicShell title={t("public.pay.title")}><div role="status" className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> {t("public.doc.loading")}</div></PublicShell>;

  const paid = info.invoice.status === "paid";

  return (
    <PublicShell business={info.invoice.business} title={t("public.pay.titleNumbered", { number: info.invoice.number })}>
      {info.invoice.status !== "sent" && info.invoice.status !== "viewed" && <div className="mb-4 flex items-center gap-3 text-sm text-muted-foreground"><StatusPill status={info.invoice.status} /></div>}
      <div className="rounded-lg border border-border p-5" aria-live="polite" aria-busy={busy || undefined}>
        {/* What the money is for: the invoice number alone says nothing to someone who just booked a class. */}
        {info.invoice.items && info.invoice.items.length > 0 && (
          <ul className="mb-4 space-y-1 border-b border-border pb-4 text-sm font-medium">
            {info.invoice.items.map((item, i) => (
              <li key={i} className="break-words"><bdi>{item.description}</bdi>{item.qty !== 1 && <span className="font-normal text-muted-foreground"> × {item.qty}</span>}</li>
            ))}
          </ul>
        )}
        <p className="text-sm text-muted-foreground">{t("public.doc.amountDue")}</p>
        <p className="text-3xl font-semibold tabular-nums">{docMoney(info.outstanding_minor, info.invoice.currency, tag)}</p>

        {paid || result === "success" ? (
          <div className="mt-5 flex items-start gap-2 text-emerald-600" role="status"><CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden /><p>{t("public.pay.received")}</p></div>
        ) : result === "failure" ? (
          <div className="mt-5 flex items-start gap-2 text-red-600" role="status"><XCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden /><p>{t("public.pay.failed")}</p></div>
        ) : null}

        {info.simulated ? (
          !paid && !info.can_pay ? (
            <p className="mt-6 text-sm" role="status">{t("public.pay.unavailable")}</p>
          ) : !paid && (
            <div className="mt-6 space-y-2">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">{t("public.doc.simulatedNote")}</p>
              <div className="flex flex-wrap gap-2">
                <Button touch onClick={() => void simulate("success")} disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} {t("public.doc.simulateSuccess")}</Button>
                <Button touch variant="outline" onClick={() => void simulate("failure")} disabled={busy}>{t("public.doc.simulateFailure")}</Button>
              </div>
            </div>
          )
        ) : (
          !paid && info.outstanding_minor > 0 && (
            <div className="mt-6 space-y-3 text-sm">
              {returned === "success" && <p role="status" className="text-muted-foreground">{t("public.doc.confirmingPayment")}</p>}
              {returned === "cancel" && <p role="status" className="text-muted-foreground">{t("public.pay.cancelled")}</p>}
              {info.checking ? (
                <p role="status">{t("public.pay.checking")}</p>
              ) : !info.can_pay ? (
                <p role="status">{t("public.pay.unavailable")}</p>
              ) : returned !== "success" && (
                <Button touch onClick={() => void checkout()} disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} {t("public.pay.continue")}</Button>
              )}
            </div>
          )
        )}
        {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
      </div>
    </PublicShell>
  );
}
