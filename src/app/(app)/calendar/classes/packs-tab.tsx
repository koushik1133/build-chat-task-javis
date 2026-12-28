"use client";

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { Check, Copy, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill } from "@/components/ui/pill";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { CustomerPicker, type PickedCustomer } from "@/components/billing/customer-picker";
import { api } from "@/components/finance/shared";
import { useFormat } from "@/components/i18n/provider";
import { fmtMoney } from "@/lib/money/format";
import { parseMinor } from "@/lib/money/minor";
import type { PackView } from "@/lib/scheduling/packs";
import { withTax } from "@/lib/scheduling/pack-price";

type Notice = { tone: "success" | "error" | "warn"; text: string };
interface BookingType {
  id: string;
  name: string;
}
interface TaxRate {
  id: string;
  name: string;
  rate_bp: number;
  is_default: boolean;
  active: boolean;
}
type PaymentChoice = "none" | "cash" | "bank" | "manual" | "pay_link";
type Method = "cash" | "bank" | "manual";

const METHOD_LABEL: Record<Method, string> = { cash: "Cash", bank: "Bank transfer", manual: "Card machine or other" };
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

export function PacksTab({ types, onNotice }: { types: BookingType[]; onNotice: (n: Notice) => void }) {
  const [packs, setPacks] = useState<PackView[] | null>(null);
  const [rates, setRates] = useState<TaxRate[]>([]);
  const [paying, setPaying] = useState<PackView | null>(null);
  const [link, setLink] = useState<{ url: string; name: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    // A failed load is said so: an empty list would read as "no packs sold" and invite selling the same pack twice.
    try {
      setPacks((await api<{ packs: PackView[] }>("/api/packs")).packs);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load the packs");
    }
  }, []);
  useEffect(() => {
    void load();
    // Tax rates need billing access; without it the pack is sold with no tax line to choose.
    api<{ rates: TaxRate[] }>("/api/tax-rates").then((r) => setRates(r.rates.filter((x) => x.active))).catch(() => setRates([]));
  }, [load]);

  async function act(p: PackView, body: Record<string, unknown>, ok: string) {
    setBusy(p.id);
    try {
      const r = await api<{ pay_url: string | null; emailed: boolean; warning: string | null }>(`/api/packs/${p.id}`, { method: "POST", body: JSON.stringify(body) });
      onNotice({ tone: r.warning ? "warn" : "success", text: r.warning ?? ok });
      if (body.action === "send_pay_link" && r.pay_url) setLink({ url: r.pay_url, name: p.contact_name ?? p.name });
      await load();
    } catch (err) {
      onNotice({ tone: "error", text: err instanceof Error ? err.message : "That did not work" });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      <SellForm types={types} rates={rates} onNotice={onNotice} onSold={(p, url) => { if (url) setLink({ url, name: p.contact_name ?? p.name }); void load(); }} />
      {link && (
        <Banner tone="info" onDismiss={() => setLink(null)}>
          <LinkRow url={link.url} label={`Pay link for ${link.name}`} />
        </Banner>
      )}
      {loadError && !packs ? (
        <ErrorState message={loadError} onRetry={() => void load()} />
      ) : !packs ? (
        <Loading label="Loading packs…" />
      ) : packs.length === 0 ? (
        <Empty title="No session packs" text="Sell or grant prepaid class credits; one is used per booking." />
      ) : (
        <TableScroller label="Session packs">
          <table className="w-full min-w-[820px] text-sm">
            <thead className={THEAD}>
              <tr>
                <th className={TH}>Customer</th>
                <th className={TH}>Pack</th>
                <th className={TH}>Remaining</th>
                <th className={TH}>Expires</th>
                <th className={TH}>Payment</th>
                <th className={TH}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {packs.map((p) => {
                const unpaid = p.invoice_id && p.invoice_status !== "paid";
                return (
                  <tr key={p.id} className="border-t border-border align-top">
                    <td className="px-3 py-2">
                      <a className="font-medium underline-offset-4 hover:underline" href={`/crm?contact=${p.contact_id}`}>{p.contact_name ?? p.contact_email ?? "Customer"}</a>
                      {p.contact_email && p.contact_name && <p className="text-xs text-muted-foreground">{p.contact_email}</p>}
                    </td>
                    <td className="px-3 py-2">
                      {p.name}
                      <p className="text-xs text-muted-foreground">{p.booking_type_name ?? "Any class"}</p>
                    </td>
                    <td className="px-3 py-2 tabular-nums">{p.remaining}/{p.total}</td>
                    <td className="px-3 py-2">{p.expires_at ? fmtDate(p.expires_at) : "Never"}</td>
                    <td className="px-3 py-2">
                      {!p.invoice_id ? (
                        <Pill tone="neutral">No charge</Pill>
                      ) : p.invoice_status === "paid" ? (
                        <Pill tone="success">Paid</Pill>
                      ) : (
                        <Pill tone="warning">Unpaid</Pill>
                      )}
                      {p.invoice_id && p.invoice_total_minor !== null && p.invoice_currency && (
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {fmtMoney(p.invoice_total_minor, p.invoice_currency)} · <a className="underline" href={`/billing?invoice=${p.invoice_id}`}>{p.invoice_number}</a>
                        </p>
                      )}
                      {unpaid && (
                        <p className="mt-0.5 text-xs text-muted-foreground">{p.usable ? "Usable before it is paid" : "Credits work once it is paid"}</p>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {unpaid ? (
                        <div className="flex flex-wrap gap-1">
                          <Button data-creates size="sm" variant="outline" touch disabled={busy === p.id} onClick={() => setPaying(p)}>Record payment</Button>
                          <Button size="sm" variant="outline" touch disabled={busy === p.id} onClick={() => void act(p, { action: "send_pay_link" }, "Pay link sent.")}>
                            {busy === p.id && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden />} Send pay link
                          </Button>
                          {!p.usable && <Button size="sm" variant="ghost" touch disabled={busy === p.id} onClick={() => void act(p, { action: "release" }, "The sessions can be used now.")}>Allow use now</Button>}
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableScroller>
      )}
      {paying && (
        <PaymentDialog
          pack={paying}
          onClose={() => setPaying(null)}
          onDone={async () => {
            setPaying(null);
            onNotice({ tone: "success", text: "Payment recorded. The sessions can be used." });
            await load();
          }}
        />
      )}
    </div>
  );
}

function LinkRow({ url, label }: { url: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm font-medium">{label}</span>
      <Input readOnly value={url} aria-label={label} dir="ltr" className="min-w-0 flex-1" onFocus={(e) => e.currentTarget.select()} />
      <Button type="button" size="sm" variant="outline" touch onClick={() => { void navigator.clipboard.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => undefined); }}>
        {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
        <span className="ms-1">{copied ? "Copied" : "Copy"}</span>
      </Button>
    </div>
  );
}

function PaymentDialog({ pack, onClose, onDone }: { pack: PackView; onClose: () => void; onDone: () => Promise<void> }) {
  const [method, setMethod] = useState<Method>("cash");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const owed = pack.invoice_total_minor !== null ? pack.invoice_total_minor - (pack.invoice_paid_minor ?? 0) : null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/packs/${pack.id}`, { method: "POST", body: JSON.stringify({ action: "record_payment", method, reference: reference.trim() || null }) });
      await onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not record the payment");
      setBusy(false);
    }
  }
  return (
    <Dialog title="Record payment" description={owed !== null && pack.invoice_currency ? `${pack.contact_name ?? "The customer"} owes ${fmtMoney(owed, pack.invoice_currency)} for ${pack.name}.` : undefined} onClose={onClose} size="sm">
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <Field label="How did they pay?">
          <Select value={method} onChange={(e) => setMethod(e.target.value as Method)}>
            {(Object.keys(METHOD_LABEL) as Method[]).map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}
          </Select>
        </Field>
        <Field label="Receipt number or note" hint="Optional."><Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120} /></Field>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Record payment</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

function SellForm({ types, rates, onNotice, onSold }: { types: BookingType[]; rates: TaxRate[]; onNotice: (n: Notice) => void; onSold: (p: PackView, payUrl: string | null) => void }) {
  const currency = useFormat().currency;
  const group = useId();
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [contact, setContact] = useState<PickedCustomer | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [sessions, setSessions] = useState("10");
  const [typeId, setTypeId] = useState("");
  const [price, setPrice] = useState("");
  const [taxId, setTaxId] = useState<string | null>(null);
  const [days, setDays] = useState("");
  const [early, setEarly] = useState(false);
  const [payment, setPayment] = useState<PaymentChoice>("none");
  const [busy, setBusy] = useState(false);

  // The workspace's default rate is preselected once the rates arrive; choosing "No tax" is kept.
  const defaultRate = rates.find((r) => r.is_default)?.id ?? "";
  const chosen = taxId === null ? defaultRate : taxId;
  const rate = rates.find((r) => r.id === chosen) ?? null;
  // Text that is not an amount ("$120", "about 50") must not quietly become a free pack whose sessions work at once.
  const parsed = price.trim() ? parseMinor(price, currency) : 0;
  const badPrice = parsed === null;
  const priceMinor = parsed ?? 0;
  const totals = useMemo(() => withTax(priceMinor, rate?.rate_bp ?? 0), [priceMinor, rate]);
  const sold = priceMinor > 0;
  const customerOk = mode === "existing" ? Boolean(contact) : name.trim().length > 0 && /.+@.+\..+/.test(email.trim());

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const body = {
        ...(mode === "existing" ? { contact_id: contact?.id } : { contact: { name: name.trim(), email: email.trim() } }),
        sessions: Math.max(1, Number(sessions) || 1),
        booking_type_id: typeId || null,
        ...(sold ? { price_minor: priceMinor, currency, tax_rate_id: chosen || null, release_before_paid: early, payment } : {}),
        ...(days.trim() ? { valid_days: Math.max(1, Number(days) || 1) } : {}),
      };
      const r = await api<{ pack: PackView; pay_url: string | null; warning: string | null }>("/api/packs", { method: "POST", body: JSON.stringify(body) });
      onNotice({
        tone: r.warning ? "warn" : "success",
        text: r.warning ?? (!sold ? "Pack granted." : payment === "none" ? "Pack created with an unpaid invoice. Record the payment or send a pay link when you are ready." : payment === "pay_link" ? "Pack created and a pay link was emailed." : "Pack sold and the payment recorded. The sessions can be used."),
      });
      onSold(r.pack, r.pay_url);
      setContact(null);
      setName("");
      setEmail("");
      setPrice("");
      setPayment("none");
      setEarly(false);
    } catch (err) {
      onNotice({ tone: "error", text: err instanceof Error ? err.message : "Could not create the pack" });
    } finally {
      setBusy(false);
    }
  }

  const choice = "flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border px-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5 sm:min-h-0 sm:py-1.5";
  return (
    <form data-creates onSubmit={(e) => void submit(e)} className="space-y-3 rounded-lg border border-border p-3" aria-label="Sell a session pack">
      <h2 className="text-sm font-semibold">Sell or grant a pack</h2>
      <div className="grid gap-3 lg:grid-cols-2">
        <fieldset className="space-y-2">
          <legend className="mb-1 text-xs font-medium">Customer</legend>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Customer">
            <label className={choice}><input type="radio" name={`${group}-who`} checked={mode === "existing"} onChange={() => setMode("existing")} /> Existing</label>
            <label className={choice}><input type="radio" name={`${group}-who`} checked={mode === "new"} onChange={() => setMode("new")} /> New customer</label>
          </div>
          {mode === "existing" ? (
            <Field label="Find customer"><CustomerPicker value={contact} onChange={setContact} emptyText="No customer matches. Check the spelling, or choose New customer." /></Field>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoComplete="off" /></Field>
              <Field label="Email" required><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={320} autoComplete="off" /></Field>
            </div>
          )}
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Sessions"><Input type="number" min={1} max={1000} value={sessions} onChange={(e) => setSessions(e.target.value)} /></Field>
          <Field label="Valid for"><Select value={typeId} onChange={(e) => setTypeId(e.target.value)}>
            <option value="">Any class</option>
            {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select></Field>
          <Field label="Price" hint={`Leave empty to give the sessions for free. In ${currency}.`} error={badPrice ? "Enter a number, for example 120 or 120.50." : undefined}><Input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
          <Field label="Expires after (days)" hint="Leave empty for no expiry."><Input type="number" min={1} max={3650} value={days} onChange={(e) => setDays(e.target.value)} /></Field>
        </div>
      </div>
      {sold && (
        <div className="grid gap-3 lg:grid-cols-2">
          <div className="space-y-2">
            <Field label="Tax">
              <Select value={chosen} onChange={(e) => setTaxId(e.target.value)} disabled={rates.length === 0}>
                <option value="">No tax</option>
                {rates.map((r) => <option key={r.id} value={r.id}>{r.name} ({(r.rate_bp / 100).toFixed(2)}%)</option>)}
              </Select>
            </Field>
            <p className="text-sm tabular-nums" aria-live="polite">
              {totals.tax > 0 ? <>Price {fmtMoney(priceMinor, currency)} + tax {fmtMoney(totals.tax, currency)} = <strong>{fmtMoney(totals.total, currency)}</strong></> : <>They pay <strong>{fmtMoney(totals.total, currency)}</strong></>}
            </p>
            <Checkbox label="Let them use the sessions before it is paid" checked={early} onChange={(e) => setEarly(e.target.checked)} />
          </div>
          <fieldset className="space-y-1">
            <legend className="mb-1 text-xs font-medium">Payment</legend>
            <div className="grid gap-1 sm:grid-cols-2" role="radiogroup" aria-label="Payment">
              {([["none", "Decide later (unpaid invoice)"], ["cash", "Paid in cash"], ["bank", "Paid by bank transfer"], ["manual", "Paid another way"], ["pay_link", "Email a pay link"]] as Array<[PaymentChoice, string]>).map(([v, label]) => (
                <label key={v} className={choice}><input type="radio" name={`${group}-pay`} checked={payment === v} onChange={() => setPayment(v)} /> {label}</label>
              ))}
            </div>
          </fieldset>
        </div>
      )}
      <Button type="submit" size="sm" touch disabled={busy || !customerOk || badPrice}>
        {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} {sold ? "Sell pack" : "Grant pack"}
      </Button>
    </form>
  );
}
