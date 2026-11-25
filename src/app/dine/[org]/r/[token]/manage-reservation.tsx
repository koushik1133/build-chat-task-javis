"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { useFormat, useLocale, useT } from "@/components/i18n/provider";
import { LocalizedError, localizedMessage, publicErrorText } from "@/components/i18n/public-error";
import type { MessageKey } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import type { PublicReservation } from "@/lib/restaurant/public";

const STATUS: Partial<Record<string, MessageKey>> = {
  pending_deposit: "public.dine.status.pending_deposit",
  booked: "public.dine.status.booked",
  confirmed: "public.dine.status.confirmed",
  seated: "public.dine.status.seated",
  completed: "public.dine.status.completed",
  cancelled: "public.dine.status.cancelled",
  no_show: "public.dine.status.no_show",
  expired: "public.dine.status.expired",
};

/** Confirm or cancel. Opening the link changes nothing: both need a press here. */
export function ManageReservation({ org, token, initial }: { org: string; token: string; initial: PublicReservation }) {
  const t = useT();
  const f = useFormat();
  const locale = useLocale();
  const [r, setR] = useState(initial);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const deposit = r.currency ? f.money(r.deposit_minor, r.currency) : "";

  async function act(action: "confirm" | "cancel") {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/dine/${encodeURIComponent(org)}/r/${encodeURIComponent(token)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const body = (await res.json().catch(() => null)) as { reservation?: PublicReservation; error?: string } | null;
      if (!res.ok || !body?.reservation) throw new LocalizedError(publicErrorText(t, locale, res.status, body, {}, "public.dine.failed"));
      setR(body.reservation);
      setAsking(false);
      setNotice({ tone: "success", text: t(action === "confirm" ? "public.dine.confirmedDone" : "public.dine.cancelledDone") });
    } catch (err) {
      setNotice({ tone: "error", text: localizedMessage(err, t("public.dine.failed")) });
    } finally {
      setBusy(false);
    }
  }

  const spin = busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;
  return (
    <div className="mx-auto w-full max-w-xl px-4 py-10 sm:px-6">
      <h1 className="text-2xl font-semibold">{t("public.dine.manage")}</h1>
      <div className="mt-6 space-y-4 rounded-lg border border-border bg-card p-5">
        {notice && <Banner tone={notice.tone}>{notice.text}</Banner>}
        <p className="text-lg font-semibold">{f.date(r.starts_at, { timeZone: r.timezone, dateStyle: "full", timeStyle: "short" })}</p>
        <p className="text-sm text-muted-foreground"><bdi>{r.name}</bdi> · {t("public.dine.partyCount", { count: r.party })}</p>
        <p className="text-sm">{STATUS[r.status] ? t(STATUS[r.status] as MessageKey) : r.status}</p>
        {r.deposit_minor > 0 && r.deposit_status !== "none" && <p className="text-sm">{t("public.dine.deposit")}: <span className="tabular-nums">{deposit}</span></p>}
        {asking ? (
          <div className="space-y-3 rounded-lg border border-border p-4" role="group" aria-label={t("public.dine.cancelAsk")}>
            <p className="text-sm font-medium">{t("public.dine.cancelAsk")}</p>
            {r.deposit_status === "paid" && <p className="text-sm text-muted-foreground">{t(r.refund_on_cancel ? "public.dine.cancelRefund" : "public.dine.cancelNoRefund", { amount: deposit })}</p>}
            <div className="flex flex-wrap gap-2">
              <Button variant="destructive" touch disabled={busy} onClick={() => void act("cancel")}>{spin} {t("public.dine.cancel")}</Button>
              <Button variant="outline" touch disabled={busy} onClick={() => setAsking(false)}>{t("public.dine.keep")}</Button>
            </div>
          </div>
        ) : (
          (r.can_confirm || r.can_cancel) && (
            <div className="flex flex-wrap gap-2">
              {r.can_confirm && <Button touch disabled={busy} onClick={() => void act("confirm")}>{spin} {t("public.dine.confirm")}</Button>}
              {r.can_cancel && <Button variant="outline" touch disabled={busy} onClick={() => setAsking(true)}>{t("public.dine.cancel")}</Button>}
            </div>
          )
        )}
      </div>
    </div>
  );
}
