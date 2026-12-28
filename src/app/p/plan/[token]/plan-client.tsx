"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { PublicShell } from "@/components/billing/shared";
import { Pill, type Tone } from "@/components/ui/pill";
import { useTn } from "@/components/i18n/provider";
import { publicRequest, useDocI18n } from "@/components/billing/public-doc";
import { docErrorMessage, docMoney, docStatusLabel, PublicApiError } from "@/lib/billing/doc-view";
import type { PlanInvoiceDTO } from "@/lib/plans/checkout";

interface Info {
  invoice: PlanInvoiceDTO;
  provider: string;
}

const STATUS_TONE: Record<string, Tone> = { open: "warning", paid: "success", failed: "danger" };

/** Public checkout / return page for a KernelHub plan invoice. `returned` is `?outcome=`. */
export function PlanClient({ token, returned }: { token: string; returned: string | null }) {
  const { t, tag } = useDocI18n();
  const tn = useTn();
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<"success" | "failure" | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setInfo(await publicRequest<Info>(`/api/p/plan/${token}`));
    } catch (e) {
      setError(
        e instanceof PublicApiError
          ? e.code === "expired"
            ? t("public.plan.linkExpired")
            : e.code === "not_found"
              ? t("public.plan.linkInvalid")
              : e.code === "rate_limited"
                ? t("public.doc.err.rateLimited")
                : t("public.plan.loadError")
          : t("public.plan.loadNetworkError")
      );
    }
  }, [token, t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function simulate(outcome: "success" | "failure") {
    setBusy(true);
    setError(null);
    try {
      await publicRequest(`/api/p/plan/${token}`, { json: { outcome } });
      setResult(outcome);
      await load();
    } catch (e) {
      setError(docErrorMessage(e, t, "public.doc.paymentFailed"));
    } finally {
      setBusy(false);
    }
  }

  if (error && !info) {
    return (
      <PublicShell title={t("public.plan.title")}>
        <ErrorState message={error} onRetry={() => void load()} />
      </PublicShell>
    );
  }
  if (!info) {
    return (
      <PublicShell title={t("public.plan.title")}>
        <Loading label={t("public.plan.loading")} />
      </PublicShell>
    );
  }

  const purchase = info.invoice;
  const paid = purchase.status === "paid";
  const kind =
    purchase.kind === "upgrade"
      ? t("public.plan.kindUpgrade")
      : purchase.kind === "seats"
        ? t("public.plan.kindSeats")
        : purchase.billing_interval === "year"
          ? t("public.plan.kindAnnual")
          : t("public.plan.kindMonthly");
  const seats = tn("public.plan.seats", purchase.seats, { count: new Intl.NumberFormat(tag).format(purchase.seats) });

  return (
    <PublicShell title={t("public.plan.titleNamed", { plan: purchase.plan_name })}>
      <div className="mb-4 flex items-center gap-3 text-sm text-muted-foreground">
        <Pill tone={STATUS_TONE[purchase.status] ?? "neutral"}>{docStatusLabel(purchase.status, t)}</Pill>
      </div>
      <div className="rounded-lg border border-border p-4 sm:p-5" aria-live="polite" aria-busy={busy || undefined}>
        <p className="text-sm text-muted-foreground">{t("public.doc.amount")}</p>
        <p className="text-3xl font-semibold tabular-nums">{docMoney(purchase.amount_minor, purchase.currency, tag)}</p>
        <p className="mt-1 text-sm text-muted-foreground">{kind} · {seats}</p>

        {paid || result === "success" ? (
          <div className="mt-5 flex items-start gap-2 text-emerald-700 dark:text-emerald-300" role="status">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
            <p>{t("public.plan.received")}</p>
          </div>
        ) : purchase.status === "failed" || result === "failure" ? (
          <div className="mt-5 flex items-start gap-2 text-red-700 dark:text-red-300" role="status">
            <XCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
            <p>{t("public.plan.failed")}</p>
          </div>
        ) : null}

        {info.provider === "simulated" ? (
          !paid &&
          purchase.status === "open" && (
            <div className="mt-6 space-y-2">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("public.doc.simulatedNote")}</p>
              <div className="flex flex-wrap gap-2">
                <Button touch onClick={() => void simulate("success")} disabled={busy}>
                  {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} {t("public.doc.simulateSuccess")}
                </Button>
                <Button touch variant="outline" onClick={() => void simulate("failure")} disabled={busy}>
                  {t("public.doc.simulateFailure")}
                </Button>
              </div>
            </div>
          )
        ) : (
          <p className="mt-6 text-sm text-muted-foreground">
            {returned === "success"
              ? t("public.doc.confirmingPayment")
              : returned === "cancel"
                ? t("public.plan.cancelled")
                : t("public.doc.redirecting")}
          </p>
        )}
        {error && (
          <Banner tone="error" className="mt-4" onDismiss={() => setError(null)}>
            {error}
          </Banner>
        )}
      </div>
      <p className="mt-4 text-sm">
        <Link href="/settings/plan" className="inline-flex min-h-11 items-center rounded-md underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0">
          {t("public.plan.back")}
        </Link>
      </p>
    </PublicShell>
  );
}
