"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Banner } from "@/components/ui/feedback";
import { fmtDate, fmtMoney } from "@/lib/money/format";
import { minorStep, minorToText, parseMinor } from "@/lib/money/minor";
import { MANUAL_METHODS, MANUAL_METHOD_LABELS, type ManualMethod } from "@/lib/money/manual-methods";

export interface PayableInvoice {
  id: string;
  number: string;
  currency: string;
  total_minor: number;
  paid_minor: number;
  outstanding_minor: number;
  contact_name: string | null;
  contact_email: string | null;
}

const spinner = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((typeof data?.detail === "string" ? data.detail : data?.detail?.formErrors?.[0]) ?? data?.error ?? `Request failed (${res.status})`);
  return data as T;
}

/** Today in the person's own calendar, as YYYY-MM-DD (the server reads it as the day the money came in). */
function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The form's own checks: amount between zero and the balance. Returns the amount in minor units, or an error to show. */
export function checkPaymentAmount(text: string, currency: string, outstanding: number): { minor: number; error: string | null } {
  if (text.trim() === "" || !Number.isFinite(Number(text))) return { minor: 0, error: "Enter the amount received." };
  const minor = parseMinor(text, currency) ?? 0;
  if (minor <= 0) return { minor, error: `Enter more than ${fmtMoney(0, currency)}.` };
  if (minor > outstanding) return { minor, error: `That is more than the balance. Enter at most ${fmtMoney(outstanding, currency)}.` };
  return { minor, error: null };
}

/**
 * Record money taken outside the payment provider: cash, a bank transfer, a cheque, a card machine, UPI. The amount
 * starts at the balance; a smaller one records a part payment. The same form submitted twice records one payment.
 */
export function RecordPaymentDialog({ invoice, onClose, onDone }: { invoice: PayableInvoice; onClose: () => void; onDone: (msg: string) => void }) {
  // One value per time the form is opened: a double click or a retry sends the same key.
  const key = useRef<string>("");
  if (!key.current) key.current = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(36).slice(2, 10)}`;
  const [amount, setAmount] = useState(minorToText(invoice.outstanding_minor, invoice.currency));
  const [method, setMethod] = useState<ManualMethod>("cash");
  const [paidOn, setPaidOn] = useState(today());
  const [reference, setReference] = useState("");
  const [receipt, setReceipt] = useState(Boolean(invoice.contact_email));
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const check = useMemo(() => checkPaymentAmount(amount, invoice.currency, invoice.outstanding_minor), [amount, invoice.currency, invoice.outstanding_minor]);
  const left = Math.max(0, invoice.outstanding_minor - (check.error ? 0 : check.minor));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (check.error || saving) return;
    setSaving(true);
    setError(null);
    try {
      const r = await api<{ duplicate: boolean }>(`/api/invoices/${invoice.id}/payments`, {
        method: "POST",
        body: JSON.stringify({
          amount_minor: check.minor,
          method,
          paid_on: paidOn || undefined,
          reference: reference.trim() || null,
          idempotency_key: key.current,
          send_receipt: receipt && Boolean(invoice.contact_email),
        }),
      });
      const rest = Math.max(0, invoice.outstanding_minor - check.minor);
      onDone(
        `${r.duplicate ? "Already recorded: " : "Recorded "}${fmtMoney(check.minor, invoice.currency)} on ${invoice.number}. ${rest === 0 ? "It is paid in full." : `${fmtMoney(rest, invoice.currency)} is still owed.`}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not record the payment.");
      setSaving(false);
    }
  }

  return (
    <Dialog title={`Record payment on ${invoice.number}`} description={`${invoice.contact_name ?? "No customer"} · ${fmtMoney(invoice.outstanding_minor, invoice.currency)} owed of ${fmtMoney(invoice.total_minor, invoice.currency)}`} onClose={onClose} size="md">
      <form onSubmit={submit} className="space-y-4">
        {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={`Amount received (${invoice.currency})`} hint={`Balance ${fmtMoney(invoice.outstanding_minor, invoice.currency)}. Enter less for a part payment.`} error={touched ? check.error : null} required>
            <Input type="number" inputMode="decimal" min={0} step={minorStep(invoice.currency)} value={amount} onChange={(e) => setAmount(e.target.value)} onBlur={() => setTouched(true)} autoFocus />
          </Field>
          <Field label="Paid by" required>
            <Select value={method} onChange={(e) => setMethod(e.target.value as ManualMethod)}>
              {MANUAL_METHODS.map((m) => <option key={m} value={m}>{MANUAL_METHOD_LABELS[m]}</option>)}
            </Select>
          </Field>
          <Field label="Date received" required>
            <Input type="date" value={paidOn} max={today()} required onChange={(e) => setPaidOn(e.target.value)} />
          </Field>
          <Field label="Reference" hint="Cheque number or bank reference. Optional.">
            <Input value={reference} maxLength={120} onChange={(e) => setReference(e.target.value)} />
          </Field>
        </div>
        {!check.error && check.minor > 0 && (
          <p role="status" className="text-sm text-muted-foreground">
            {left === 0 ? "This settles the invoice." : `${fmtMoney(left, invoice.currency)} will still be owed.`}
          </p>
        )}
        <div>
          <Checkbox
            checked={receipt && Boolean(invoice.contact_email)}
            disabled={!invoice.contact_email}
            onChange={(e) => setReceipt(e.target.checked)}
            label={invoice.contact_email ? `Email a receipt to ${invoice.contact_email}` : "No email address on file, so no receipt can be sent"}
          />
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" touch onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" touch disabled={saving || (touched && Boolean(check.error))}>
            {saving && spinner} {check.error ? "Record payment" : `Record ${fmtMoney(check.minor, invoice.currency)}`}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

interface PaymentLine {
  id: string; provider: string; method: string | null; reference: string | null; amount_minor: number; currency: string; status: string;
  created_at: string; refunded_minor: number; receipt_sent_at: string | null;
}

const PROVIDER_LABEL: Record<string, string> = { cash: "Cash", bank: "Bank transfer", manual: "Other", stripe: "Card (online)", razorpay: "Online", simulated: "Online (test)", gift_card: "Gift card", deposit: "Deposit", security_deposit: "Security deposit" };

function methodText(p: PaymentLine): string {
  if (p.method && p.method in MANUAL_METHOD_LABELS) return MANUAL_METHOD_LABELS[p.method as ManualMethod];
  return PROVIDER_LABEL[p.provider] ?? p.provider;
}

/** Every payment on an invoice, with a button to email the customer its receipt again. */
export function PaymentsDialog({ invoice, onClose, onNotice }: { invoice: PayableInvoice; onClose: () => void; onNotice: (n: { tone: "success" | "error"; text: string }) => void }) {
  const [payments, setPayments] = useState<PaymentLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [to, setTo] = useState("");

  async function load(signal?: AbortSignal) {
    try {
      const d = await api<{ payments: PaymentLine[] }>(`/api/invoices/${invoice.id}/payments`, { signal });
      setPayments(d.payments.filter((p) => p.status === "succeeded"));
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      setError(e instanceof Error ? e.message : "Could not load the payments.");
    }
  }
  useEffect(() => {
    const ctrl = new AbortController();
    void load(ctrl.signal);
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice.id]);

  async function resend(p: PaymentLine) {
    setBusy(p.id);
    setError(null);
    try {
      const r = await api<{ to: string; number: string }>(`/api/invoices/${invoice.id}/payments/${p.id}/receipt`, { method: "POST", body: JSON.stringify(to.trim() ? { to: to.trim() } : {}) });
      onNotice({ tone: "success", text: `Receipt ${r.number} emailed to ${r.to}.` });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send the receipt.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog title={`Payments on ${invoice.number}`} description={`${fmtMoney(invoice.paid_minor, invoice.currency)} paid of ${fmtMoney(invoice.total_minor, invoice.currency)}`} onClose={onClose} size="lg">
      <div className="space-y-4">
        {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
        {payments === null ? (
          <p role="status" className="text-sm text-muted-foreground">Loading payments…</p>
        ) : payments.length === 0 ? (
          <p className="text-sm text-muted-foreground">No payments yet.</p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border" aria-label="Payments">
            {payments.map((p) => (
              <li key={p.id} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 text-sm">
                  <p className="font-medium tabular-nums">
                    {fmtMoney(p.amount_minor, p.currency)} <span className="font-normal text-muted-foreground">· {methodText(p)} · {fmtDate(p.created_at)}</span>
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {p.reference ? `Ref ${p.reference}` : "No reference"}
                    {p.refunded_minor > 0 && ` · ${fmtMoney(p.refunded_minor, p.currency)} refunded`}
                    {p.receipt_sent_at ? ` · receipt sent ${fmtDate(p.receipt_sent_at)}` : " · no receipt sent"}
                  </p>
                </div>
                <Button type="button" size="sm" variant="outline" touch disabled={busy !== null} onClick={() => void resend(p)} aria-label={`Email the receipt for ${fmtMoney(p.amount_minor, p.currency)} again`}>
                  {busy === p.id ? spinner : <Mail className="h-3.5 w-3.5" aria-hidden />} {p.receipt_sent_at ? "Resend receipt" : "Send receipt"}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <Field label="Send to a different address" hint={invoice.contact_email ? `Blank sends to ${invoice.contact_email}.` : "Needed: this customer has no email address on file."}>
          <Input type="email" value={to} placeholder="name@example.com" onChange={(e) => setTo(e.target.value)} />
        </Field>
        <DialogFooter>
          <Button type="button" variant="ghost" touch onClick={onClose}>Close</Button>
        </DialogFooter>
      </div>
    </Dialog>
  );
}
