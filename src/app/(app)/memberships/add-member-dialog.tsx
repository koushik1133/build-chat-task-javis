"use client";

import { useEffect, useId, useState } from "react";
import { Check, Copy, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { Banner } from "@/components/ui/feedback";
import { addedText } from "./added-text";
import { CustomerPicker, type PickedCustomer } from "@/components/billing/customer-picker";
import { api } from "@/components/finance/shared";
import { fmtMoney } from "@/lib/money/format";
import type { PlanDTO } from "@/lib/memberships/plans";
import type { SubscriptionDTO } from "@/lib/memberships/store";
import type { PaymentCapabilities } from "@/lib/payments/resolve";

type Payment = "invoice" | "cash" | "pay_link";

const every = (interval: string, count: number) => (count === 1 ? interval : `${count} ${interval}s`);
// The date on this person's clock, not the UTC one.
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * Staff add a member: pick or type the customer, the plan, the start date and how they pay. The membership is made
 * through the same sign-up path as the public page, so billing, renewals and reminders work the same.
 */
export function AddMemberDialog({ plans, caps, onClose, onAdded }: { plans: PlanDTO[]; caps: PaymentCapabilities | null; onClose: () => void; onAdded: (text: string) => void }) {
  const live = plans.filter((p) => p.active);
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [contact, setContact] = useState<PickedCustomer | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [planId, setPlanId] = useState(live[0]?.id ?? "");
  const [start, setStart] = useState(today());
  const [quantity, setQuantity] = useState("1");
  const [payment, setPayment] = useState<Payment>("invoice");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ payUrl: string | null; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const group = useId();

  const plan = live.find((p) => p.id === planId) ?? null;
  const owes = plan ? plan.amount_minor + plan.setup_fee_minor > 0 : false;
  const canLink = !owes || caps === null || caps.checkout.supported;
  // A pay link needs online payment; when it is not available the choice moves to an invoice.
  useEffect(() => {
    if (payment === "pay_link" && !canLink) setPayment("invoice");
  }, [payment, canLink]);

  const customerOk = mode === "existing" ? Boolean(contact) : name.trim().length > 0 && /.+@.+\..+/.test(email.trim());
  const emailMissing = mode === "existing" && contact && !contact.email && payment !== "cash";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!plan) return;
    setBusy(true);
    setError(null);
    try {
      const body = {
        plan_id: plan.id,
        ...(mode === "existing" ? { contact_id: contact?.id } : { contact: { name: name.trim(), email: email.trim(), ...(phone.trim() ? { phone: phone.trim() } : {}) } }),
        quantity: plan.allow_quantity ? Math.max(1, Number(quantity) || 1) : 1,
        start_date: start || undefined,
        payment,
        ...(payment === "cash" && reference.trim() ? { reference: reference.trim() } : {}),
      };
      const r = await api<{ subscription: SubscriptionDTO | null; pay_url: string | null }>("/api/memberships/subscriptions", { method: "POST", body: JSON.stringify(body) });
      const who = r.subscription?.contact_name ?? (mode === "new" ? name.trim() : contact?.full_name) ?? "The customer";
      const text = addedText({ who, plan: plan.name, payment, owes, emailed: Boolean(r.subscription ? r.subscription.contact_email : mode === "new" ? email.trim() : contact?.email) });
      if (r.pay_url) {
        setDone({ payUrl: r.pay_url, text });
      } else {
        onAdded(text);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the member");
    } finally {
      setBusy(false);
    }
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Could not copy the link");
    }
  }

  if (done) {
    return (
      <Dialog title="Member added" onClose={() => onAdded(done.text)} size="md">
        <div className="space-y-3 text-sm">
          <Banner tone="success">{done.text}</Banner>
          {done.payUrl && (
            <div>
              <p className="mb-1 text-xs font-medium">Pay link</p>
              <div className="flex gap-2">
                <Input readOnly value={done.payUrl} aria-label="Pay link" onFocus={(e) => e.currentTarget.select()} dir="ltr" />
                <Button type="button" variant="outline" touch onClick={() => void copy(done.payUrl as string)}>
                  {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
                  <span className="ms-1">{copied ? "Copied" : "Copy"}</span>
                </Button>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button type="button" touch onClick={() => onAdded(done.text)}>Done</Button>
          </DialogFooter>
        </div>
      </Dialog>
    );
  }

  const choice = "flex min-h-11 cursor-pointer items-start gap-2 rounded-md border border-border p-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60 sm:min-h-0";
  return (
    <Dialog title="Add member" description="Enrol a customer yourself, without the sign-up page." onClose={onClose} size="lg">
      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        {error && <Banner tone="error">{error}</Banner>}
        {live.length === 0 && <Banner tone="info">Create a plan first. Members join a plan.</Banner>}

        <fieldset className="space-y-2">
          <legend className="mb-1 text-xs font-medium">Customer</legend>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Customer">
            <label className={choice}><input type="radio" name={`${group}-who`} checked={mode === "existing"} onChange={() => setMode("existing")} className="mt-0.5" /> Existing customer</label>
            <label className={choice}><input type="radio" name={`${group}-who`} checked={mode === "new"} onChange={() => setMode("new")} className="mt-0.5" /> New customer</label>
          </div>
          {mode === "existing" ? (
            <div>
              <Field label="Find customer"><CustomerPicker value={contact} onChange={setContact} emptyText="No customer matches. Check the spelling, or choose New customer." /></Field>
              {emailMissing && <p className="mt-1 text-xs text-muted-foreground">This customer has no email address, so nothing can be emailed to them. Mark the payment as paid, or add their email to the contact first.</p>}
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoComplete="off" /></Field>
              <Field label="Email" required hint="An existing customer with this email is reused."><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={320} autoComplete="off" /></Field>
              <Field label="Phone"><Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} autoComplete="off" /></Field>
            </div>
          )}
        </fieldset>

        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Plan" required className="sm:col-span-2">
            <Select value={planId} onChange={(e) => setPlanId(e.target.value)} required>
              {live.map((p) => (
                <option key={p.id} value={p.id}>{p.name} ({fmtMoney(p.amount_minor, p.currency)} / {every(p.interval, p.interval_count)})</option>
              ))}
            </Select>
          </Field>
          <Field label="Starts on" required hint="Back-date to move an existing member across.">
            <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} required />
          </Field>
        </div>
        {plan?.allow_quantity && (
          <Field label="Seats" className="max-w-32"><Input type="number" min={1} max={100} value={quantity} onChange={(e) => setQuantity(e.target.value)} /></Field>
        )}
        {plan && plan.trial_days > 0 && <p className="text-xs text-muted-foreground">The free trial of this plan is not applied here: the first period is billed from the start date.</p>}

        <fieldset className="space-y-2">
          <legend className="mb-1 text-xs font-medium">How do they pay?</legend>
          <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="How they pay">
            <label className={choice}>
              <input type="radio" name={`${group}-pay`} checked={payment === "invoice"} onChange={() => setPayment("invoice")} className="mt-0.5" />
              <span><span className="block font-medium">Invoice now</span><span className="text-xs text-muted-foreground">They join straight away and are emailed an invoice to pay later.</span></span>
            </label>
            <label className={choice}>
              <input type="radio" name={`${group}-pay`} checked={payment === "cash"} onChange={() => setPayment("cash")} className="mt-0.5" />
              <span><span className="block font-medium">Paid in cash</span><span className="text-xs text-muted-foreground">You took the payment. It is recorded and they join now.</span></span>
            </label>
            <label className={choice}>
              <input type="radio" name={`${group}-pay`} checked={payment === "pay_link"} disabled={!canLink} onChange={() => setPayment("pay_link")} className="mt-0.5" />
              <span><span className="block font-medium">Send a pay link</span><span className="text-xs text-muted-foreground">{canLink ? "They join when they pay online." : "Online payment is not set up yet."}</span></span>
            </label>
          </div>
          {payment === "cash" && (
            <Field label="Receipt number or note" hint="Optional. Kept with the payment."><Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120} /></Field>
          )}
          {!owes && plan && <p className="text-xs text-muted-foreground">This plan is free, so nothing is invoiced.</p>}
        </fieldset>

        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !plan || !customerOk}>
            {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Add member
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
