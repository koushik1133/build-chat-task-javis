"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Pill, type Tone } from "@/components/ui/pill";
import { PublicShell } from "@/components/billing/shared";
import { publicRequest, useDocI18n } from "@/components/billing/public-doc";
import { docDate, docErrorMessage, docMoney, docStatusLabel, PublicApiError } from "@/lib/billing/doc-view";
import { useFormat } from "@/components/i18n/provider";
import { cardReasonKey } from "@/lib/payments/reason-keys";

interface Item { seq: number; due_at: string; amount_minor: number; due_minor: number; status: string }
interface Plan { business: string; invoice_number: string; status: string; total_minor: number; paid_minor: number; remaining_minor: number; currency: string; autopay: boolean; instalments: Item[]; consent_text: string | null; simulated: boolean; can_pay: boolean; can_save: boolean; save_reason: string | null }

const TONE: Record<string, Tone> = { paid: "success", failed: "danger", processing: "info", scheduled: "neutral", cancelled: "neutral" };

/** `setup` is set when the customer comes back from saving a card on the payment provider's page. */
export function InstalmentsClient({ token, setup }: { token: string; setup: string | null }) {
  const i18n = useDocI18n();
  const { t, tag, locale } = i18n;
  const fmt = useFormat();
  const [p, setP] = useState<Plan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [agreed, setAgreed] = useState(false);

  const load = useCallback(async () => {
    try {
      setP((await publicRequest<{ plan: Plan }>(`/api/p/instalments/${token}?lang=${locale}`)).plan);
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
        const r = await publicRequest<{ plan: Plan }>(`/api/p/instalments/${token}`, { json: { action: "finish", setup } });
        if (stop) return;
        setP(r.plan);
        if (r.plan.status === "proposed" && ++tries < 12) {
          window.setTimeout(() => void ask(), 5_000);
          return;
        }
      } catch (e) {
        if (!stop) setError(e instanceof PublicApiError && e.code === "card_declined" ? t("public.instalments.declined") : docErrorMessage(e, t, "public.card.notSaved"));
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
      const r = await publicRequest<{ plan: Plan; pay_url: string | null }>(`/api/p/instalments/${token}`, { json });
      setP(r.plan);
      if (r.pay_url) {
        window.location.href = r.pay_url;
        return;
      }
    } catch (e) {
      setError(e instanceof PublicApiError && e.code === "card_declined" ? t("public.instalments.declined") : docErrorMessage(e, t, "public.deposit.failed"));
    }
    setBusy(false);
  }

  if (!p) {
    return (
      <PublicShell title={t("public.instalments.title")}>
        {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : <div role="status" className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> {t("public.doc.loading")}</div>}
      </PublicShell>
    );
  }
  const money = (m: number) => docMoney(m, p.currency, tag);
  const label = (s: string) => (s === "scheduled" || s === "processing" ? t("public.instalments.scheduled") : s === "cancelled" ? t("public.instalments.cancelled") : docStatusLabel(s, t));
  const open = p.status === "active" || p.status === "past_due" || p.status === "defaulted";
  const accept = (autopay: boolean, simulate?: "decline") => void act({ action: "accept", consent: true, autopay, lang: locale, ...(autopay && p.simulated ? { simulate: simulate ?? "ok" } : {}) });

  return (
    <PublicShell business={p.business} title={t("public.instalments.forInvoice", { number: p.invoice_number })}>
      <p className="text-sm text-muted-foreground">
        {t("public.instalments.total", { amount: money(p.total_minor) })}
        {p.paid_minor > 0 && <> · {t("public.invoice.paidSoFar", { amount: money(p.paid_minor) })}</>}
      </p>
      <ol className="mt-4 divide-y divide-border rounded-lg border border-border">
        {p.instalments.map((i) => (
          <li key={i.seq} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
            <span className="min-w-0">
              <span className="block font-medium">{t("public.instalments.item", { n: fmt.number(i.seq), count: fmt.number(p.instalments.length) })}</span>
              <span className="text-muted-foreground">{docDate(i.due_at, i18n)}</span>
            </span>
            <span className="flex items-center gap-2 tabular-nums">
              {money(i.due_minor || i.amount_minor)} <Pill tone={TONE[i.status] ?? "neutral"}>{label(i.status)}</Pill>
            </span>
          </li>
        ))}
      </ol>

      <div className="mt-6" aria-live="polite" aria-busy={busy || undefined}>
        {p.status === "proposed" && confirming ? (
          <p role="status" className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> {t("public.card.confirming")}</p>
        ) : p.status === "proposed" && !p.can_pay ? (
          <p role="status" className="text-sm">{t("public.pay.unavailable")}</p>
        ) : p.status === "proposed" ? (
          <div className="space-y-4">
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
              <span>{p.consent_text}</span>
            </label>
            {p.can_save ? <p className="text-xs text-muted-foreground">{t(p.simulated ? "public.doc.simulatedNote" : "public.card.nextPage")}</p> : <p className="text-xs text-muted-foreground" role="status">{t(cardReasonKey(p.save_reason))}</p>}
            <div className="flex flex-wrap gap-2">
              {p.can_save && <Button touch disabled={!agreed || busy} onClick={() => accept(true)}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} {t("public.instalments.accept")}</Button>}
              {p.simulated && <Button touch variant="outline" disabled={!agreed || busy} onClick={() => accept(true, "decline")}>{t("public.portal.membership.saveDecliningCard")}</Button>}
              <Button touch variant="outline" disabled={!agreed || busy} onClick={() => accept(false)}>{t("public.instalments.manual")}</Button>
            </div>
          </div>
        ) : open ? (
          <div className="space-y-3">
            <p className="text-sm">{t("public.instalments.active")}</p>
            <div className="flex flex-wrap gap-2">
              {p.can_pay ? <Button touch disabled={busy} onClick={() => void act({ action: "pay_next" })}>{t("public.instalments.payNext")}</Button> : <p role="status" className="text-sm text-muted-foreground">{t("public.pay.unavailable")}</p>}
              {p.autopay && <Button touch variant="outline" disabled={busy} onClick={() => void act({ action: "pay_off" })}>{t("public.instalments.payOff")} ({money(p.remaining_minor)})</Button>}
            </div>
          </div>
        ) : (
          <p role="status" className="text-sm">{t(p.status === "completed" ? "public.instalments.completed" : "public.instalments.cancelled")}</p>
        )}
        {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
      </div>
    </PublicShell>
  );
}
