"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { api, fromMinor, toMinor } from "@/components/finance/shared";
import { useFormat } from "@/components/i18n/provider";
import { PaymentNotice, usePaymentCapabilities } from "@/components/payments/capability";
import type { DepositMode, RuleTarget } from "@/lib/payment-plans/pure";
import type { PaymentRule } from "@/lib/payment-plans/rules";

interface Form { mode: DepositMode; percent: string; amount: string; refundable: boolean; cutoff: string; hold: string; card: boolean; max: string }
const BLANK: Form = { mode: "none", percent: "20", amount: "", refundable: true, cutoff: "24", hold: "60", card: false, max: "" };

/** Deposit and saved card rule of one booking type, quote or service. */
export function PaymentRuleDialog({ kind, targetId, title, currency: targetCurrency, forClass = false, onClose, onSaved }: { kind: RuleTarget; targetId: string; title: string; /** Currency of what is sold; the organization's when it has none. */ currency?: string | null; /** Worded for paying a class online; saved card settings are left as they are. */ forClass?: boolean; onClose: () => void; onSaved: (msg: string) => void }) {
  const [f, setF] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const caps = usePaymentCapabilities();
  const org = useFormat().currency;
  const currency = (targetCurrency || org).toUpperCase();
  const canSave = caps?.savedMethods.supported !== false;
  // "Full price" is 100 percent; kept apart so the choice stays put while the percent box is being typed in.
  const [full, setFull] = useState(false);

  useEffect(() => {
    let live = true;
    api<{ rules: PaymentRule[] }>(`/api/payment-plans/rules?kind=${kind}`)
      .then(({ rules }) => {
        if (!live) return;
        const r = rules.find((x) => x.target_id === targetId);
        setFull(r?.deposit_mode === "percent" && r.percent_bp === 10_000);
        setF(r ? { mode: r.deposit_mode, percent: r.percent_bp ? String(r.percent_bp / 100) : "20", amount: r.amount_minor ? fromMinor(r.amount_minor, currency) : "", refundable: r.refundable, cutoff: String(r.cutoff_hours), hold: String(r.hold_minutes), card: r.card_on_file, max: r.max_charge_minor ? fromMinor(r.max_charge_minor, currency) : "" } : BLANK);
      })
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : "Could not load the rule."));
    return () => {
      live = false;
    };
  }, [kind, targetId, currency]);

  async function save() {
    if (!f) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/payment-plans/rules", {
        method: "PUT",
        body: JSON.stringify({
          target_kind: kind, target_id: targetId, deposit_mode: f.mode, refundable: f.refundable, cutoff_hours: Math.max(0, Math.round(Number(f.cutoff) || 0)), hold_minutes: Math.max(10, Math.round(Number(f.hold) || 60)),
          ...(f.mode === "percent" ? { percent_bp: forClass && full ? 10_000 : Math.round((Number(f.percent) || 0) * 100) } : {}),
          ...(f.mode === "fixed" ? { amount_minor: toMinor(f.amount, currency) } : {}),
          card_on_file: f.card, ...(f.card ? { max_charge_minor: toMinor(f.max, currency) } : {}),
        }),
      });
      onSaved(forClass ? "Online payment saved." : "Payment terms saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
      setBusy(false);
    }
  }

  const set = (p: Partial<Form>) => setF((x) => (x ? { ...x, ...p } : x));
  return (
    <Dialog title={`${forClass ? "Online payment" : "Payment terms"}: ${title}`} onClose={onClose}>
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      {!f ? (
        error ? null : <Loading label="Loading terms…" />
      ) : (
        <div className="space-y-4">
          {forClass && (
            <>
              <p className="text-sm text-muted-foreground">Appointments of this type use the same terms.</p>
              <PaymentNotice needs={["checkout"]} caps={caps} className="mb-0" />
            </>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={forClass ? "Pay when booking" : "Deposit"}>
              <Select
                value={forClass && full && f.mode === "percent" ? "full" : f.mode}
                onChange={(e) => {
                  setFull(e.target.value === "full");
                  set({ mode: e.target.value === "full" ? "percent" : (e.target.value as DepositMode) });
                }}
              >
                <option value="none">{forClass ? "Nothing" : "No deposit"}</option>
                {forClass && <option value="full">The full price</option>}
                <option value="percent">{forClass ? "Part of the price (percent)" : "Percent of the price"}</option>
                <option value="fixed">Fixed amount</option>
              </Select>
            </Field>
            {f.mode === "percent" && !(forClass && full) && <Field label="Percent"><Input type="number" min={1} max={100} step="0.01" value={f.percent} onChange={(e) => set({ percent: e.target.value })} /></Field>}
            {f.mode === "fixed" && <Field label="Amount"><Input inputMode="decimal" value={f.amount} placeholder={fromMinor(toMinor("50", currency), currency)} onChange={(e) => set({ amount: e.target.value })} /></Field>}
          </div>
          {f.mode !== "none" && (
            <div className="space-y-3">
              <Checkbox label={forClass ? "Give the money back when the customer cancels in time" : "Give the deposit back when the customer cancels in time"} checked={f.refundable} onChange={(e) => set({ refundable: e.target.checked })} />
              {kind === "booking_type" && (
                <div className="grid gap-3 sm:grid-cols-2">
                  {f.refundable && <Field label="Cancel at least (hours before)" hint={forClass ? "Later than this, or a no show, and you keep the money." : "Later than this, or a no show, and you keep the deposit."}><Input type="number" min={0} value={f.cutoff} onChange={(e) => set({ cutoff: e.target.value })} /></Field>}
                  <Field label="Keep an unpaid booking for (minutes)" hint={forClass ? "Then the place opens up again." : "Then the time opens up again."}><Input type="number" min={10} value={f.hold} onChange={(e) => set({ hold: e.target.value })} /></Field>
                </div>
              )}
            </div>
          )}
          {kind === "booking_type" && !forClass && (
            <div className="space-y-3 border-t border-border pt-4">
              <PaymentNotice needs={["checkout", "savedMethods"]} caps={caps} className="mb-0" />
              {(canSave || f.card) && <Checkbox label="Ask for a saved card for missed appointments and late cancellations" checked={f.card} onChange={(e) => set({ card: e.target.checked })} />}
              {f.card && <Field label="Most you may charge in total" hint="The customer sees and agrees to this amount. It cannot be passed."><Input inputMode="decimal" value={f.max} placeholder={fromMinor(toMinor("40", currency), currency)} onChange={(e) => set({ max: e.target.value })} /></Field>}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" touch onClick={onClose}>Cancel</Button>
            <Button touch disabled={busy} onClick={() => void save()}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Save</Button>
          </DialogFooter>
        </div>
      )}
    </Dialog>
  );
}
