"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarClock, CreditCard, Loader2, PiggyBank } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Banner, ErrorState } from "@/components/ui/feedback";
import { Pill, type Tone } from "@/components/ui/pill";
import { useT } from "@/components/i18n/provider";
import type { PortalPayments } from "@/lib/payment-plans/portal";
import { EmptyNote, Section, useApiErrorText, usePortalFormat, useStatusLabel } from "./portal-ui";

const TONE: Record<string, Tone> = { paid: "success", completed: "success", active: "success", applied: "success", held: "info", pending: "warning", past_due: "danger", failed: "danger", defaulted: "danger" };

/** Deposits, payment plans and saved cards of the portal customer. */
export function PaymentsTab({ token }: { token: string }) {
  const t = useT();
  const f = usePortalFormat();
  const label = useStatusLabel();
  const statusLabel = (s: string) => label(s === "defaulted" ? "past_due" : s === "applying" || s === "refunding" ? "held" : s);
  const apiError = useApiErrorText();
  const [data, setData] = useState<PortalPayments | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const res = await fetch(`/api/p/portal/${token}/payments`, { cache: "no-store" });
      if (!res.ok) throw new Error("load_failed");
      setData((await res.json()) as PortalPayments);
    } catch {
      setFailed(true);
    }
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  async function act(action: "remove_card" | "pay_off" | "pay_next", id: string) {
    setBusy(id);
    setError(null);
    try {
      const res = await fetch(`/api/p/portal/${token}/payments`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, id }) });
      const body = (await res.json().catch(() => null)) as { pay_url?: string | null } | null;
      if (!res.ok) setError(apiError(res.status, body, t("public.deposit.failed")));
      else if (body?.pay_url) {
        window.location.href = body.pay_url;
        return;
      } else await load();
    } catch {
      setError(t("public.deposit.failed"));
    } finally {
      setBusy(null);
    }
  }

  async function remove(id: string) {
    if (await confirmDialog({ title: t("public.card.remove"), body: "", confirmLabel: t("public.card.remove"), tone: "danger" })) await act("remove_card", id);
  }

  if (failed) return <ErrorState message={t("public.portal.loadFailed")} onRetry={() => void load()} />;
  if (!data) return <div role="status" className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> {t("common.loading")}</div>;

  return (
    <div className="space-y-4">
      {error && <div role="alert"><Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner></div>}
      {!data.online && data.plans.length + data.deposits.length > 0 && <Banner tone="info">{t("public.pay.unavailable")}</Banner>}

      <Section icon={CalendarClock} title={t("public.instalments.title")} id="pay-plans">
        {data.plans.length === 0 ? <EmptyNote text="–" /> : data.plans.map((p) => (
          <div key={p.id} className="border-b border-border/60 py-3 last:border-0">
            <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
              {t("public.instalments.forInvoice", { number: p.invoice_number })} <Pill tone={TONE[p.status] ?? "neutral"}>{statusLabel(p.status)}</Pill>
            </p>
            <ul className="mt-2 space-y-1 text-sm">
              {p.instalments.map((i) => (
                <li key={i.id} className="flex flex-wrap justify-between gap-2">
                  <span className="text-muted-foreground">{f.dateOnly(i.due_at)}</span>
                  <span className="tabular-nums">{f.money(i.due_minor || i.amount_minor, i.currency)} <Pill tone={TONE[i.status] ?? "neutral"}>{i.status === "scheduled" || i.status === "processing" ? t("public.instalments.scheduled") : statusLabel(i.status)}</Pill></span>
                </li>
              ))}
            </ul>
            <div className="mt-3 flex flex-wrap gap-2">
              {p.path && <Button asChild size="sm" variant="outline" touch><a href={p.path}>{t("public.portal.view")}</a></Button>}
              {["active", "past_due", "defaulted"].includes(p.status) && (
                <>
                  {data.online && <Button size="sm" touch disabled={busy !== null} onClick={() => void act("pay_next", p.id)}>{t("public.instalments.payNext")}</Button>}
                  {p.autopay && <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={() => void act("pay_off", p.id)}>{t("public.instalments.payOff")} ({f.money(p.remaining_minor, p.currency)})</Button>}
                </>
              )}
            </div>
          </div>
        ))}
      </Section>

      <Section icon={PiggyBank} title={t("public.portal.payments.deposits")} id="pay-deposits">
        {data.deposits.length === 0 ? <EmptyNote text="–" /> : (
          <ul className="divide-y divide-border/60">
            {data.deposits.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span className="min-w-0">
                  <span className="font-medium">{d.label}</span> <Pill tone={TONE[d.status] ?? "neutral"}>{statusLabel(d.status)}</Pill>
                  <span className="block text-xs text-muted-foreground">{!d.refundable ? t("public.deposit.notRefundable") : d.cutoff_hours > 0 ? t("public.deposit.refundableUntil", { hours: f.number(d.cutoff_hours) }) : t("public.deposit.refundable")}</span>
                </span>
                <span className="flex items-center gap-2 tabular-nums">
                  {f.money(d.amount_minor, d.currency)}
                  {d.path && data.online && <Button asChild size="sm" touch><a href={d.path}>{t("public.deposit.pay")}</a></Button>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section icon={CreditCard} title={t("public.portal.payments.cards")} id="pay-cards">
        {data.cards.length === 0 ? <EmptyNote text="–" /> : (
          <ul className="divide-y divide-border/60">
            {data.cards.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{c.label ?? t("public.card.title")}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t("public.portal.payments.limit", { max: f.money(c.max_charge_minor, c.currency) })}
                    {c.charged_minor > 0 && ` · ${t("public.card.charged", { amount: f.money(c.charged_minor, c.currency) })}`}
                  </span>
                  {c.consent_text && <span className="mt-1 block text-xs text-muted-foreground">{c.consent_text}</span>}
                </span>
                {c.status === "active" ? (
                  <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={() => void remove(c.id)}>{t("public.card.remove")}</Button>
                ) : c.path ? (
                  <Button asChild size="sm" variant="outline" touch><a href={c.path}>{t("public.card.save")}</a></Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
