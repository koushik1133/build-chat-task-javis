"use client";

import { useState } from "react";
import { Check, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/components/i18n/provider";
import { fmtMinorMoney } from "@/lib/money/minor";

export function CancelBookingCard({ token, what = null, money = null }: { token: string; what?: { name: string; when: string } | null; money?: { amountMinor: number; currency: string; refunded: boolean } | null }) {
  const t = useT();
  const amount = money ? fmtMinorMoney(money.amountMinor, money.currency) : "";
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);

  async function cancel() {
    setState("busy");
    setMessage(null);
    try {
      const res = await fetch(`/api/book/cancel/${encodeURIComponent(token)}`, { method: "POST" });
      if (res.status === 404) setMessage(t("public.booking.cancel.invalidLink"));
      else if (res.status === 429) setMessage(t("public.common.tooManyRequests"));
      // 409: the class has started (or the seat is already closed), so only the organiser can change it now.
      else if (res.status === 409) setMessage(t("public.booking.cancel.started"));
      else if (!res.ok) setMessage(t("public.booking.cancel.failed"));
      else {
        setState("done");
        return;
      }
    } catch {
      setMessage(t("public.common.networkError"));
    }
    setState("error");
  }

  return (
    <main className="mx-auto max-w-md px-4 py-16">
      <div className="rounded-2xl border border-border bg-card p-8 text-center">
        {state === "done" ? (
          <div role="status">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
              <Check className="h-6 w-6" aria-hidden />
            </div>
            <h1 className="text-xl font-semibold">{t("public.booking.cancel.doneTitle")}</h1>
            <p className="mt-2 text-sm text-muted-foreground">{t("public.booking.cancel.doneText")}</p>
            {money && <p className="mt-2 text-sm">{t(money.refunded ? "public.booking.cancel.moneyReturned" : "public.booking.cancel.moneyKept", { amount })}</p>}
          </div>
        ) : (
          <>
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-secondary text-muted-foreground">
              <XCircle className="h-6 w-6" aria-hidden />
            </div>
            <h1 className="text-xl font-semibold">{t("public.booking.cancel.title")}</h1>
            {what && (
              <p className="mt-3 text-sm">
                <bdi className="block font-medium">{what.name}</bdi>
                <span className="block text-muted-foreground">{what.when}</span>
              </p>
            )}
            <p className="mt-2 text-sm text-muted-foreground">{t("public.booking.cancel.text")}</p>
            {money && <p className="mt-2 text-sm font-medium">{t(money.refunded ? "public.booking.cancel.moneyBack" : "public.booking.cancel.moneyKept", { amount })}</p>}
            {message && (
              <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">
                {message}
              </p>
            )}
            <Button variant="destructive" className="mt-6" onClick={cancel} disabled={state === "busy"}>
              {state === "busy" && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}
              {t("public.booking.cancel.confirm")}
            </Button>
          </>
        )}
      </div>
    </main>
  );
}
