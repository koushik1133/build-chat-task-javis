"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { api } from "@/components/finance/shared";
import { PaymentRuleDialog } from "@/components/payment-plans/rule-dialog";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";
import { fmtMinorMoney } from "@/lib/money/minor";
import type { PaymentRule } from "@/lib/payment-plans/rules";

type Notice = { tone: "success" | "error" | "warn"; text: string };

/** Whether customers pay for this class when they book it online, and what happens to the money if they cancel. */
export function OnlinePayPanel({ typeId, typeName, priceMinor, currency: typeCurrency, onNotice }: { typeId: string; typeName: string; priceMinor: number | null; currency?: string | null; onNotice: (n: Notice) => void }) {
  const workspace = useWorkspaceCurrency();
  const currency = (typeCurrency || workspace).toUpperCase();
  const [rule, setRule] = useState<PaymentRule | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api<{ rules: PaymentRule[] }>("/api/payment-plans/rules?kind=booking_type");
      setRule(r.rules.find((x) => x.target_id === typeId) ?? null);
      setState("ready");
    } catch {
      setState("failed");
    }
  }, [typeId]);
  useEffect(() => {
    setState("loading");
    void load();
  }, [load]);

  const summary = () => {
    if (!rule || rule.deposit_mode === "none") return "Customers do not pay online when they book this class.";
    const what =
      rule.deposit_mode === "fixed"
        ? fmtMinorMoney(rule.amount_minor ?? 0, currency)
        : rule.percent_bp === 10_000
          ? "the full price"
          : `${(rule.percent_bp ?? 0) / 100}% of the price`;
    const back = !rule.refundable ? "It is not returned if they cancel." : rule.cutoff_hours > 0 ? `It is returned if they cancel at least ${rule.cutoff_hours} hours before.` : "It is returned if they cancel before the class starts.";
    return `Customers pay ${what} when they book. ${back}`;
  };

  return (
    <section aria-labelledby="online-pay-h" className="space-y-2 rounded-lg border border-border p-4">
      <h3 id="online-pay-h" className="text-sm font-semibold">
        Online payment
      </h3>
      {state === "loading" ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : state === "failed" ? (
        <Banner tone="error">The payment setting could not be loaded. Reload the page to try again.</Banner>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{summary()}</p>
          {rule && rule.deposit_mode !== "none" && !priceMinor && <Banner tone="warn">This class has no price yet, so nothing is charged. Set a price on the calendar.</Banner>}
          <Button size="sm" variant="outline" touch onClick={() => setOpen(true)}>
            Change online payment
          </Button>
        </>
      )}
      {open && (
        <PaymentRuleDialog
          forClass
          kind="booking_type"
          targetId={typeId}
          title={typeName}
          currency={typeCurrency}
          onClose={() => setOpen(false)}
          onSaved={(text) => {
            setOpen(false);
            onNotice({ tone: "success", text });
            void load();
          }}
        />
      )}
    </section>
  );
}
