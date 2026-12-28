"use client";

import { useEffect, useRef, useState } from "react";
import { CreditCard, IdCard, Loader2, Pause, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Banner } from "@/components/ui/feedback";
import { Pill, type Tone } from "@/components/ui/pill";
import { useT, useTn } from "@/components/i18n/provider";
import type { PluralKey } from "@/lib/i18n";
import type { PortalData } from "@/lib/portal";
import type { PortalMembership } from "@/lib/memberships/portal";
import { cardReasonKey } from "@/lib/payments/reason-keys";
import { EmptyNote, Section, humanize, useApiErrorText, usePortalFormat, useStatusLabel } from "./portal-ui";

const TONE: Record<string, Tone> = { active: "success", trialing: "info", past_due: "danger", paused: "warning", cancelled: "neutral", expired: "neutral", incomplete: "warning" };
const INVOICE_TONE: Record<string, Tone> = { paid: "success", sent: "warning", overdue: "danger", partially_paid: "warning", void: "neutral" };

const INTERVAL_KEY: Record<string, PluralKey> = {
  week: "public.portal.membership.interval.week",
  month: "public.portal.membership.interval.month",
  quarter: "public.portal.membership.interval.quarter",
  year: "public.portal.membership.interval.year",
};

type Action = "cancel" | "keep" | "pause" | "resume" | "update_payment_method" | "save_card";

/** Membership self-service: plan, next charge, benefits, payment method, pause/resume, cancel at period end. */
export function MembershipTab({ data, token, onChanged }: { data: PortalData; token: string; onChanged: () => Promise<void> }) {
  const t = useT();
  const tn = useTn();
  const f = usePortalFormat();
  const statusLabel = useStatusLabel();
  const apiError = useApiErrorText();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const items = data.memberships ?? [];

  const every = (interval: string, count: number) => {
    const key = INTERVAL_KEY[interval];
    return key ? tn(key, count) : count === 1 ? humanize(interval) : `${f.number(count)} ${humanize(interval)}`;
  };

  async function run(m: PortalMembership, action: Action, extra: Record<string, unknown>, okText: string) {
    setBusy(`${m.id}:${action}`);
    setNotice(null);
    try {
      const res = await fetch(`/api/p/portal/${token}/memberships`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, subscription_id: m.id, ...extra }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setNotice({ tone: "error", text: apiError(res.status, body, t("public.portal.membership.failed")) });
        return;
      }
      const url = (body as { url?: unknown } | null)?.url;
      if (typeof url === "string") {
        window.location.href = url;
        return;
      }
      setNotice({ tone: "success", text: okText });
      await onChanged();
    } catch {
      setNotice({ tone: "error", text: t("public.portal.membership.failed") });
    } finally {
      setBusy(null);
    }
  }

  // Back from saving a card on the payment provider's page (?setup=…&sub=…).
  const asked = useRef(false);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const setup = q.get("setup");
    const sub = q.get("sub");
    if (!setup || !sub || asked.current) return;
    asked.current = true;
    let tries = 0;
    const ask = async (): Promise<void> => {
      const res = await fetch(`/api/p/portal/${token}/memberships`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "finish_card", subscription_id: sub, setup }) }).catch(() => null);
      const body = (await res?.json().catch(() => null)) as { setup?: string } | null;
      if (res?.ok && body?.setup === "pending" && ++tries < 12) {
        setNotice({ tone: "success", text: t("public.card.confirming") });
        window.setTimeout(() => void ask(), 5_000);
        return;
      }
      const ok = res?.ok && body?.setup === "completed";
      setNotice({ tone: ok ? "success" : "error", text: t(ok ? "public.portal.membership.cardSaved" : "public.card.notSaved") });
      if (ok) await onChanged();
    };
    void ask();
  }, [token, t, onChanged]);

  async function cancel(m: PortalMembership) {
    const ok = await confirmDialog({
      title: t("public.portal.membership.cancelTitle"),
      body: m.currentPeriodEnd ? t("public.portal.membership.cancelBody", { date: f.dateOnly(m.currentPeriodEnd) }) : t("public.portal.membership.cancelBodyNoDate"),
      confirmLabel: t("public.portal.membership.cancelConfirm"),
      cancelLabel: t("public.portal.membership.cancelKeep"),
      tone: "danger",
    });
    if (ok) await run(m, "cancel", {}, t("public.portal.membership.cancelled"));
  }

  if (items.length === 0) {
    return (
      <Section icon={IdCard} title={t("public.portal.membership.title")} id="mem-empty">
        <EmptyNote text={t("public.portal.membership.none")} />
      </Section>
    );
  }

  return (
    <div className="space-y-4">
      {notice && (
        <div role="status">
          <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Banner>
        </div>
      )}
      {items.map((m) => (
        <Section
          key={m.id}
          icon={IdCard}
          title={m.planName}
          id={`mem-${m.id}`}
          aside={<Pill tone={TONE[m.status] ?? "neutral"}>{statusLabel(m.status)}</Pill>}
        >
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted-foreground">{t("public.portal.membership.price")}</dt>
              <dd>
                {t("public.portal.membership.pricePer", { price: f.money(m.amountMinor * m.quantity, m.currency), interval: every(m.interval, m.intervalCount) })}
                {m.quantity > 1 ? ` ${t("public.portal.membership.quantity", { count: f.number(m.quantity) })}` : ""}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">
                {t(m.cancelAtPeriodEnd ? "public.portal.membership.endsOn" : m.trialEndsAt && m.status === "trialing" ? "public.portal.membership.trialEnds" : "public.portal.membership.nextCharge")}
              </dt>
              <dd>
                {m.cancelAtPeriodEnd
                  ? m.currentPeriodEnd ? f.dateOnly(m.currentPeriodEnd) : "—"
                  : m.status === "trialing" && m.trialEndsAt ? f.dateOnly(m.trialEndsAt)
                  : m.nextChargeAt && m.status !== "cancelled" && m.status !== "expired" ? f.dateOnly(m.nextChargeAt) : "—"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t("public.portal.membership.paymentMethod")}</dt>
              <dd>{t(m.hasPaymentMethod ? "public.portal.membership.cardOnFile" : "public.portal.membership.noCard")}</dd>
            </div>
            {m.pauseUntil && (
              <div>
                <dt className="text-xs text-muted-foreground">{t("public.portal.membership.pausedUntil")}</dt>
                <dd>{f.dateOnly(m.pauseUntil)}</dd>
              </div>
            )}
          </dl>

          {m.benefits.length > 0 && (
            <ul className="mt-3 list-disc space-y-1 ps-5 text-sm" aria-label={t("public.portal.membership.benefits")}>
              {m.benefits.map((b, i) => <li key={`${i}-${b.label}`}>{b.label}</li>)}
            </ul>
          )}

          {m.status === "past_due" && <Banner tone="warn" className="mt-3">{t("public.portal.membership.pastDue")}</Banner>}
          {m.saveCardReason && <p className="mt-3 text-xs text-muted-foreground">{t(cardReasonKey(m.saveCardReason))}</p>}
          {m.cancelAtPeriodEnd && <Banner tone="info" className="mt-3">{t("public.portal.membership.endingNotice")}</Banner>}

          <div className="mt-4 flex flex-wrap gap-2">
            {m.payUrl && <Button asChild size="sm" touch><a href={m.payUrl}>{t("public.portal.membership.payNow")}</a></Button>}
            {m.canSaveCard && (
              <Button variant="outline" size="sm" touch disabled={busy !== null} onClick={() => void run(m, "save_card", {}, "")}>
                {busy === `${m.id}:save_card` ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <CreditCard className="h-4 w-4" aria-hidden />} {t("public.portal.membership.saveCard")}
              </Button>
            )}
            {m.simulatedPaymentMethod && (
              <>
                <Button variant="outline" size="sm" touch disabled={busy !== null} onClick={() => void run(m, "update_payment_method", { simulate: "ok" }, t("public.portal.membership.testCardSaved"))}>
                  {busy === `${m.id}:update_payment_method` ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <CreditCard className="h-4 w-4" aria-hidden />} {t("public.portal.membership.saveTestCard")}
                </Button>
                <Button variant="outline" size="sm" touch disabled={busy !== null} onClick={() => void run(m, "update_payment_method", { simulate: "decline" }, t("public.portal.membership.decliningCardSaved"))}>
                  {t("public.portal.membership.saveDecliningCard")}
                </Button>
              </>
            )}
            {m.canPause && (
              <Button variant="outline" size="sm" touch disabled={busy !== null} onClick={() => void run(m, "pause", {}, t("public.portal.membership.paused"))}>
                <Pause className="h-4 w-4" aria-hidden /> {t("public.portal.membership.pause")}
              </Button>
            )}
            {m.canResume && (
              <Button variant="outline" size="sm" touch disabled={busy !== null} onClick={() => void run(m, "resume", {}, t("public.portal.membership.resumed"))}>
                <Play className="h-4 w-4" aria-hidden /> {t("public.portal.membership.resume")}
              </Button>
            )}
            {m.cancelAtPeriodEnd && m.status !== "cancelled" && m.status !== "expired" && (
              <Button variant="outline" size="sm" touch disabled={busy !== null} onClick={() => void run(m, "keep", {}, t("public.portal.membership.kept"))}>{t("public.portal.membership.keep")}</Button>
            )}
            {m.canCancel && (
              <Button variant="outline" size="sm" touch disabled={busy !== null} onClick={() => void cancel(m)}>{t("public.portal.membership.cancel")}</Button>
            )}
          </div>

          {m.invoices.length > 0 && (
            <div className="mt-5">
              <h3 className="mb-1 text-xs font-medium text-muted-foreground">{t("public.portal.membership.invoices")}</h3>
              <ul className="divide-y divide-border/60">
                {m.invoices.map((i) => (
                  <li key={i.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                    <div>
                      <span className="font-medium">{i.number}</span>{" "}
                      <Pill tone={INVOICE_TONE[i.status] ?? "neutral"} className="ms-1">{statusLabel(i.status)}</Pill>
                      <div className="text-xs text-muted-foreground">{f.money(i.totalMinor, i.currency)} · {f.dateOnly(i.createdAt)}</div>
                    </div>
                    {i.path && <Button asChild variant="outline" size="sm" touch><a href={i.path}>{t("public.portal.view")}</a></Button>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Section>
      ))}
    </div>
  );
}
