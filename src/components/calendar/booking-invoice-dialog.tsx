"use client";

import { useCallback, useEffect, useState } from "react";
import { Banner, Loading } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { StatusPill } from "@/components/ui/pill";
import { api, fromMinor, minorStep, toMinor } from "@/components/finance/shared";
import { fmtMinorMoney } from "@/lib/money/minor";
import type { BookingBilling } from "@/lib/calendar/booking-invoice";

type Notice = { tone: "success" | "error" | "warn" | "info"; text: string };

/**
 * Invoice a finished appointment. Nothing is created until staff press "Create invoice": the first step shows what the
 * invoice will say (customer, service, price) and any deposit already held; the second takes the payment (send the
 * invoice, copy a pay link, or record cash / card / bank payment taken at the appointment).
 */
export function BookingInvoiceDialog({
  bookingId,
  customerName,
  customerEmail,
  onClose,
  onChanged,
}: {
  bookingId: string;
  customerName: string;
  customerEmail: string | null;
  onClose: () => void;
  /** Called after anything changed (an invoice was raised or paid) so the screen can refresh. */
  onChanged: () => void;
}) {
  const [billing, setBilling] = useState<BookingBilling | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [method, setMethod] = useState("cash");
  const [amount, setAmount] = useState("");

  const load = useCallback(async () => {
    try {
      setBilling((await api<{ billing: BookingBilling }>(`/api/bookings/${bookingId}/invoice`)).billing);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the invoice details");
    }
  }, [bookingId]);
  useEffect(() => {
    void load();
  }, [load]);

  const inv = billing?.invoice ?? null;
  // Part payment: the field is empty for "everything still owed".
  const owed = inv?.outstanding_minor ?? 0;

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "That did not work" });
    } finally {
      setBusy(null);
    }
  }

  const create = () =>
    run("create", async () => {
      const r = await api<{ billing: BookingBilling; created: boolean; note: string | null; invoice: { number: string } }>(`/api/bookings/${bookingId}/invoice`, { method: "POST", body: "{}" });
      setBilling(r.billing);
      onChanged();
      setNotice({ tone: r.note ? "warn" : "success", text: [r.created ? `Invoice ${r.invoice.number} created.` : `Invoice ${r.invoice.number} is already on this appointment.`, r.note].filter(Boolean).join(" ") });
    });

  const send = () =>
    run("send", async () => {
      if (!inv) return;
      await api(`/api/invoices/${inv.id}/send`, { method: "POST", body: "{}" });
      await load();
      onChanged();
      setNotice({ tone: "success", text: `Invoice ${inv.number} sent to ${inv.contact_email ?? customerEmail ?? "the customer"}.` });
    });

  const copyLink = () =>
    run("link", async () => {
      if (!inv) return;
      const r = await api<{ url: string }>(`/api/invoices/${inv.id}/pay-link`, { method: "POST", body: "{}" });
      try {
        await navigator.clipboard.writeText(r.url);
        setNotice({ tone: "success", text: "Payment link copied. Send it to the customer." });
      } catch {
        setNotice({ tone: "info", text: `Payment link: ${r.url}` });
      }
    });

  const pay = (e: React.FormEvent) => {
    e.preventDefault();
    return run("pay", async () => {
      if (!inv || !billing) return;
      let amountMinor: number | null = null;
      if (amount.trim()) {
        amountMinor = toMinor(amount, inv.currency);
        if (!(amountMinor > 0)) throw new Error("Enter the amount as a number, for example 25.00.");
      }
      const r = await api<{ billing: BookingBilling; paid_minor: number; deposit_credited_minor: number; invoice: { status: string } }>(`/api/bookings/${bookingId}/invoice/payment`, {
        method: "POST",
        body: JSON.stringify({ method, ...(amountMinor ? { amount_minor: amountMinor } : {}) }),
      });
      setBilling(r.billing);
      setAmount("");
      onChanged();
      const bits = [r.deposit_credited_minor > 0 ? `Deposit of ${fmtMinorMoney(r.deposit_credited_minor, inv.currency)} credited.` : null, r.paid_minor > 0 ? `${fmtMinorMoney(r.paid_minor, inv.currency)} recorded.` : "Nothing more was owed."];
      setNotice({ tone: "success", text: [...bits, r.invoice.status === "paid" ? "Paid in full." : null].filter(Boolean).join(" ") });
    });
  };

  return (
    <Dialog title={inv ? `Invoice ${inv.number}` : "Invoice this appointment"} description={billing ? `${billing.service} · ${customerName}` : customerName} onClose={onClose}>
      {error ? (
        <Banner tone="error">{error}</Banner>
      ) : !billing ? (
        <Loading label="Loading…" />
      ) : (
        <div className="space-y-4 text-sm">
          {notice && (
            <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-0">
              {notice.text}
            </Banner>
          )}

          {!inv && (
            <>
              <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1">
                <dt className="text-muted-foreground">Customer</dt>
                <dd><bdi>{customerName}</bdi>{!billing.has_customer && <span className="block text-xs text-amber-700 dark:text-amber-300">No phone or email on file, so the invoice will not be linked to a customer record.</span>}</dd>
                <dt className="text-muted-foreground">Service</dt>
                <dd>{billing.service}</dd>
                <dt className="text-muted-foreground">Price</dt>
                <dd>{billing.price_minor != null && billing.price_minor > 0 ? fmtMinorMoney(billing.price_minor, billing.currency ?? "USD") : "No price set"}</dd>
                <dt className="text-muted-foreground">Tax</dt>
                <dd>Added from your tax settings.</dd>
              </dl>
              {billing.voided_invoice_number && <Banner tone="info" className="mb-0">Invoice {billing.voided_invoice_number} was voided. Creating one now replaces it.</Banner>}
              {billing.deposit && billing.deposit.held_minor > 0 && (
                <Banner tone="info" className="mb-0">
                  A deposit of {fmtMinorMoney(billing.deposit.held_minor, billing.deposit.currency)} is held for this appointment. It comes off the invoice when you send it or record a payment.
                </Banner>
              )}
              {!billing.can_invoice && billing.blocked_reason && <Banner tone="warn" className="mb-0">{billing.blocked_reason}</Banner>}
            </>
          )}

          {inv && (
            <>
              <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1">
                <dt className="text-muted-foreground">Status</dt>
                <dd><StatusPill status={inv.status} /></dd>
                <dt className="text-muted-foreground">Total</dt>
                <dd className="tabular-nums">{fmtMinorMoney(inv.total_minor, inv.currency)}</dd>
                <dt className="text-muted-foreground">Received</dt>
                <dd className="tabular-nums">{fmtMinorMoney(inv.paid_minor, inv.currency)}</dd>
                <dt className="text-muted-foreground">Still owed</dt>
                <dd className="font-medium tabular-nums">{fmtMinorMoney(inv.outstanding_minor, inv.currency)}</dd>
              </dl>
              {billing.deposit && billing.deposit.held_minor > 0 && inv.status === "draft" && (
                <Banner tone="info" className="mb-0">
                  A deposit of {fmtMinorMoney(billing.deposit.held_minor, billing.deposit.currency)} is held. It is credited when you send the invoice or record a payment below.
                </Banner>
              )}
              {inv.outstanding_minor > 0 ? (
                <>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="outline" size="sm" touch disabled={busy !== null || !(inv.contact_email ?? customerEmail)} onClick={() => void send()} title={inv.contact_email ?? customerEmail ? undefined : "This customer has no email address"}>
                      {busy === "send" ? "Sending…" : "Send to customer"}
                    </Button>
                    <Button type="button" variant="outline" size="sm" touch disabled={busy !== null} onClick={() => void copyLink()}>
                      {busy === "link" ? "Creating…" : "Copy payment link"}
                    </Button>
                    <Button asChild variant="ghost" size="sm" touch>
                      <a href={`/billing?invoice=${inv.id}`}>Open in Billing</a>
                    </Button>
                  </div>
                  <form onSubmit={(e) => void pay(e)} className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2">
                    <p className="text-xs font-medium sm:col-span-2">Payment taken at the appointment</p>
                    <Field label="How was it paid?">
                      <Select value={method} onChange={(e) => setMethod(e.target.value)}>
                        <option value="cash">Cash</option>
                        <option value="card">Card machine</option>
                        <option value="bank_transfer">Bank transfer</option>
                        <option value="other">Other</option>
                      </Select>
                    </Field>
                    <Field label={`Amount (${inv.currency})`} hint={`Leave empty for everything still owed (${fromMinor(owed, inv.currency)}).`}>
                      <Input inputMode="decimal" step={minorStep(inv.currency)} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={fromMinor(owed, inv.currency)} />
                    </Field>
                    <div className="sm:col-span-2">
                      <Button type="submit" size="sm" touch disabled={busy !== null}>
                        {busy === "pay" ? "Recording…" : "Record payment"}
                      </Button>
                    </div>
                  </form>
                </>
              ) : (
                <Banner tone="success" className="mb-0">Nothing is owed on this invoice.</Banner>
              )}
            </>
          )}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} touch>
              {inv ? "Close" : "Not now"}
            </Button>
            {!inv && (
              <Button type="button" onClick={() => void create()} disabled={busy !== null || !billing.can_invoice} touch>
                {busy === "create" ? "Creating…" : "Create invoice"}
              </Button>
            )}
          </DialogFooter>
        </div>
      )}
    </Dialog>
  );
}
