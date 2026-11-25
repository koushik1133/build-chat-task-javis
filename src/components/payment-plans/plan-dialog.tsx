"use client";

import { useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { api, toMinor } from "@/components/finance/shared";
import { PaymentNotice, usePaymentCapabilities } from "@/components/payments/capability";
import { fmtDate, fmtMoney } from "@/lib/money/format";
import { dueDates, splitAmount, type IntervalUnit } from "@/lib/payment-plans/pure";

export interface PlanInvoice { id: string; number: string; currency: string; total_minor: number; paid_minor: number; contact_name: string | null }

/** Split an invoice into instalments. The customer agrees on their own page before anything is charged. */
export function PlanDialog({ invoice, onClose, onDone }: { invoice: PlanInvoice; onClose: () => void; onDone: (msg: string) => void }) {
  const [count, setCount] = useState("3");
  const [interval, setIntervalUnit] = useState<IntervalUnit>("month");
  const [first, setFirst] = useState("");
  const [start, setStart] = useState("");
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const caps = usePaymentCapabilities(invoice.currency);
  const [error, setError] = useState<string | null>(null);
  const outstanding = Math.max(0, invoice.total_minor - invoice.paid_minor);

  const preview = useMemo(() => {
    const n = Math.round(Number(count));
    if (!Number.isInteger(n) || n < 2 || n > 36 || outstanding < n) return null;
    const f = first.trim() ? toMinor(first, invoice.currency) : 0;
    if (f < 0 || f >= outstanding) return null;
    try {
      const amounts = f > 0 ? [f, ...splitAmount(outstanding - f, n - 1)] : splitAmount(outstanding, n);
      return dueDates(start ? new Date(`${start}T12:00:00Z`) : new Date(), interval, n).map((d, i) => ({ date: d.toISOString(), amount: amounts[i] }));
    } catch {
      return null;
    }
  }, [count, interval, first, start, outstanding, invoice.currency]);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ url: string }>("/api/payment-plans", {
        method: "POST",
        body: JSON.stringify({ invoice_id: invoice.id, count: Math.round(Number(count)), interval, notify, ...(first.trim() ? { first_minor: toMinor(first, invoice.currency) } : {}), ...(start ? { first_due_at: new Date(`${start}T12:00:00Z`).toISOString() } : {}) }),
      });
      onDone(`Payment plan for ${invoice.number} is ready. Link: ${r.url}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the plan.");
      setBusy(false);
    }
  }

  return (
    <Dialog title={`Payment plan for ${invoice.number}`} onClose={onClose}>
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      <PaymentNotice needs={["checkout", "savedMethods"]} caps={caps} />
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">{invoice.contact_name ?? "The customer"} owes {fmtMoney(outstanding, invoice.currency)}. They see the schedule and agree to it before anything is charged.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Number of payments"><Input type="number" min={2} max={36} value={count} onChange={(e) => setCount(e.target.value)} /></Field>
          <Field label="Every">
            <Select value={interval} onChange={(e) => setIntervalUnit(e.target.value as IntervalUnit)}>
              <option value="week">Week</option>
              <option value="two_weeks">Two weeks</option>
              <option value="month">Month</option>
            </Select>
          </Field>
          <Field label="First payment (optional)" hint="Leave empty for equal payments."><Input inputMode="decimal" value={first} onChange={(e) => setFirst(e.target.value)} /></Field>
          <Field label="First date (optional)" hint="Leave empty to take it when they agree."><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        </div>
        {preview ? (
          <ol className="divide-y divide-border rounded-lg border border-border text-sm">
            {preview.map((p, i) => (
              <li key={i} className="flex justify-between gap-3 px-3 py-2 tabular-nums"><span>{i + 1}. {fmtDate(p.date)}</span><span>{fmtMoney(p.amount, invoice.currency)}</span></li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-muted-foreground">Enter 2 to 36 payments.</p>
        )}
        <Checkbox label="Email the link to the customer" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
        <DialogFooter>
          <Button variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button touch disabled={busy || !preview} onClick={() => void save()}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Create plan</Button>
        </DialogFooter>
      </div>
    </Dialog>
  );
}
