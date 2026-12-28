"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useFormat, useLocale, useT } from "@/components/i18n/provider";
import { LocalizedError, localizedMessage, publicErrorText } from "@/components/i18n/public-error";
import type { MessageKey } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { cardReasonKey } from "@/lib/payments/reason-keys";

const STATUS: Partial<Record<string, MessageKey>> = {
  active: "public.give.manage.statusValue.active",
  past_due: "public.give.manage.statusValue.past_due",
  paused: "public.give.manage.statusValue.paused",
  cancelled: "public.give.manage.statusValue.cancelled",
  failed: "public.give.manage.statusValue.failed",
};

interface Gift {
  amount_minor: number;
  currency: string;
  interval: string;
  status: string;
  next_charge_at: string | null;
  started_at: string;
  can_save_card: boolean;
  can_pay: boolean;
  card_reason: string | null;
}

/** Donor self-service for a regular gift (link from the first thank-you email). */
export default function ManageGiftPage() {
  const t = useT();
  const f = useFormat();
  const locale = useLocale();
  const { org, token } = useParams<{ org: string; token: string }>();
  const [g, setG] = useState<Gift | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const url = `/api/give/${encodeURIComponent(org)}/manage/${encodeURIComponent(token)}`;

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(url);
      const data = (await res.json().catch(() => null)) as { recurring?: Gift } | null;
      if (!res.ok || !data?.recurring) throw new LocalizedError(t(res.status === 404 ? "public.give.manage.invalid" : "public.give.manage.loadFailed"));
      setG(data.recurring);
    } catch (e) {
      setError(localizedMessage(e, t("public.give.manage.loadFailed")));
    }
  }, [url, t]);
  useEffect(() => {
    void load();
  }, [load]);

  /** Saving a card and paying happen on the payment provider's page. */
  async function leave(action: "save_card" | "pay") {
    setBusy(action);
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const data = (await res.json().catch(() => null)) as { url?: string; error?: string; detail?: unknown } | null;
      if (!res.ok || !data?.url) throw new LocalizedError(publicErrorText(t, locale, res.status, data, {}, "public.give.manage.failed"));
      window.location.href = data.url;
    } catch (e) {
      setNotice(localizedMessage(e, t("public.give.manage.failed")));
      setBusy(null);
    }
  }

  const asked = useRef(false);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const setup = q.get("setup");
    if (q.get("outcome") === "success") setNotice(t("public.common.thankYou"));
    if (q.get("outcome") === "cancel") setNotice(t("public.give.paymentCancelled"));
    if (!setup || asked.current) return;
    asked.current = true;
    let tries = 0;
    const ask = async (): Promise<void> => {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "finish_card", setup }) }).catch(() => null);
      const data = (await res?.json().catch(() => null)) as { status?: string } | null;
      if (data?.status === "pending") {
        setNotice(t("public.card.confirming"));
        if (++tries < 12) window.setTimeout(() => void ask(), 5_000);
        return;
      }
      setNotice(t(data?.status === "completed" ? "public.give.manage.cardSaved" : "public.card.notSaved"));
      if (data?.status === "completed") await load();
    };
    void ask();
  }, [url, t, load]);

  async function act(action: "cancel" | "pause" | "resume") {
    if (action === "cancel" && !window.confirm(t("public.give.manage.confirmStop"))) return;
    setBusy(action);
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const data = (await res.json().catch(() => null)) as { recurring?: Gift; error?: string; detail?: unknown } | null;
      if (!res.ok || !data?.recurring) throw new LocalizedError(publicErrorText(t, locale, res.status, data, {}, "public.give.manage.failed"));
      setG(data.recurring);
      setNotice(t(action === "cancel" ? "public.give.manage.stopped" : action === "pause" ? "public.give.manage.paused" : "public.give.manage.resumed"));
    } catch (e) {
      setNotice(localizedMessage(e, t("public.give.manage.failed")));
    } finally {
      setBusy(null);
    }
  }

  const spin = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;
  return (
    <div className="mx-auto w-full max-w-xl px-4 py-10 sm:px-6">
      <h1 className="text-2xl font-semibold">{t("public.give.manage.title")}</h1>
      {error ? <ErrorState className="mt-6" message={error} onRetry={() => void load()} /> : !g ? <Loading label={t("public.give.manage.loading")} /> : (
        <div className="mt-6 space-y-4 rounded-lg border border-border p-5">
          {notice && <Banner tone="info" onDismiss={() => setNotice(null)}>{notice}</Banner>}
          <p className="text-3xl font-semibold tabular-nums">{f.money(g.amount_minor, g.currency)} <span className="text-base font-normal text-muted-foreground">{t(g.interval === "year" ? "public.give.manage.perYear" : "public.give.manage.perMonth")}</span></p>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt className="text-xs text-muted-foreground">{t("public.give.manage.status")}</dt><dd>{STATUS[g.status] ? t(STATUS[g.status] as MessageKey) : g.status}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{t("public.give.manage.nextPayment")}</dt><dd>{g.status === "active" || g.status === "past_due" ? f.date(g.next_charge_at) : "—"}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{t("public.give.manage.since")}</dt><dd>{f.date(g.started_at)}</dd></div>
          </dl>
          {g.card_reason && <p className="text-xs text-muted-foreground">{t(cardReasonKey(g.card_reason))}</p>}
          <div className="flex flex-wrap gap-2">
            {g.can_pay && <Button touch onClick={() => void leave("pay")} disabled={busy !== null}>{busy === "pay" && spin} {t("public.give.manage.payNow")}</Button>}
            {g.can_save_card && <Button variant="outline" touch onClick={() => void leave("save_card")} disabled={busy !== null}>{busy === "save_card" && spin} {t("public.give.manage.updateCard")}</Button>}
            {(g.status === "active" || g.status === "past_due") && <Button variant="outline" touch onClick={() => void act("pause")} disabled={busy !== null}>{busy === "pause" && spin} {t("public.give.manage.pause")}</Button>}
            {g.status === "paused" && <Button touch onClick={() => void act("resume")} disabled={busy !== null}>{busy === "resume" && spin} {t("public.give.manage.resume")}</Button>}
            {(g.status === "active" || g.status === "past_due" || g.status === "paused") && <Button variant="outline" touch onClick={() => void act("cancel")} disabled={busy !== null}>{busy === "cancel" && spin} {t("public.give.manage.stop")}</Button>}
          </div>
        </div>
      )}
    </div>
  );
}
