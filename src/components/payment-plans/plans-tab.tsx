"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarClock, Copy, CreditCard, Loader2, PiggyBank, Plus, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Select, Textarea } from "@/components/ui/input";
import { CustomerPicker, type PickedCustomer } from "@/components/billing/customer-picker";
import { useCanEdit } from "@/components/billing/use-can-edit";
import { Pill, type Tone } from "@/components/ui/pill";
import { api, fromMinor, toMinor } from "@/components/finance/shared";
import { PaymentNotice, usePaymentCapabilities } from "@/components/payments/capability";
import { HoldsSection } from "@/components/payments/holds-section";
import { PaymentRuleDialog } from "@/components/payment-plans/rule-dialog";
import { cardChargeRequest, RepeatChargeError } from "@/components/payment-plans/card-charge";
import { fmtDate, fmtMoney } from "@/lib/money/format";
import type { CardChargeDTO, SavedMethodDTO } from "@/lib/payment-plans/cards";
import type { DepositDTO } from "@/lib/payment-plans/deposits";
import type { PlanDTO } from "@/lib/payment-plans/plans";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

const TONE: Record<string, Tone> = { active: "success", completed: "success", paid: "success", applied: "success", succeeded: "success", held: "info", proposed: "warning", pending: "warning", requested: "warning", claimed: "info", past_due: "danger", defaulted: "danger", failed: "danger", forfeited: "neutral" };
const LABEL: Record<string, string> = { proposed: "Waiting for the customer", past_due: "Past due", held: "Held", claimed: "In progress", requested: "Waiting for the customer", forfeited: "Kept", refunding: "Refund in progress", applying: "Being applied" };
const label = (s: string) => LABEL[s] ?? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");
const spinner = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;

type Notice = { tone: "success" | "info" | "error"; text: string };
type Ask = { title: string; submit: string; amount?: { label: string; value: number; max: number; currency: string }; kinds?: boolean; danger?: boolean; run: (v: { reason: string; amount: number; kind: string; confirmRepeatOf?: string }) => Promise<string> };
interface Product { id: string; name: string; kind: string; currency?: string | null }

/** Payment plans, deposits and saved cards. */
export function PlansTab({ onNotice, onChanged }: { onNotice: (n: Notice) => void; onChanged: () => void }) {
  const [plans, setPlans] = useState<PlanDTO[]>([]);
  const [deposits, setDeposits] = useState<DepositDTO[]>([]);
  const [methods, setMethods] = useState<SavedMethodDTO[]>([]);
  const [charges, setCharges] = useState<CardChargeDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [create, setCreate] = useState<null | "deposit" | "card">(null);
  const [service, setService] = useState(false);
  const caps = usePaymentCapabilities();
  const canSave = caps?.savedMethods.supported !== false;
  const canEdit = useCanEdit("billing");

  const load = useCallback(async () => {
    setError(null);
    try {
      const [p, d, c] = await Promise.all([
        api<{ plans: PlanDTO[] }>("/api/payment-plans"),
        api<{ deposits: DepositDTO[] }>("/api/payment-plans/deposits"),
        api<{ methods: SavedMethodDTO[]; charges: CardChargeDTO[] }>("/api/payment-plans/cards"),
      ]);
      setPlans(p.plans);
      setDeposits(d.deposits);
      setMethods(c.methods);
      setCharges(c.charges);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load payment plans.");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const act = async (id: string, fn: () => Promise<string>) => {
    setBusy(id);
    try {
      onNotice({ tone: "success", text: await fn() });
      onChanged();
    } catch (e) {
      onNotice({ tone: "error", text: e instanceof Error ? e.message : "Action failed." });
    } finally {
      await load();
      setBusy(null);
    }
  };
  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      return "Link copied.";
    } catch {
      return url;
    }
  };
  const planAct = (id: string, body: Record<string, unknown>) => api<{ url?: string | null; outcome?: string }>(`/api/payment-plans/${id}`, { method: "POST", body: JSON.stringify(body) });
  const depAct = (id: string, body: Record<string, unknown>) => api<{ url?: string }>(`/api/payment-plans/deposits/${id}`, { method: "POST", body: JSON.stringify(body) });

  if (loading) return <Loading label="Loading payment plans…" className="rounded-xl border border-border bg-card" />;
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;

  return (
    <div className="space-y-8">
      <PaymentNotice needs={["checkout", "savedMethods"]} caps={caps} className="mb-0" />
      <HoldsSection onNotice={onNotice} onChanged={() => void load()} />
      <section aria-labelledby="plans-h">
        <h2 id="plans-h" className="mb-2 text-sm font-semibold">Payment plans</h2>
        {plans.length === 0 ? (
          <Empty icon={<CalendarClock className="h-5 w-5" />} title="No payment plans" text="To let a customer pay in instalments, open the Invoices tab and choose More, then Pay in instalments, on their invoice." />
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {plans.map((p) => {
              const open = ["active", "past_due", "defaulted"].includes(p.status);
              const next = p.instalments.find((i) => i.status !== "paid" && i.status !== "cancelled");
              return (
                <li key={p.id} className="flex flex-col gap-3 px-4 py-3 lg:flex-row lg:items-center lg:justify-between" aria-busy={busy === p.id || undefined}>
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-sm"><span className="font-mono">{p.invoice_number}</span> <Pill tone={TONE[p.status] ?? "neutral"}>{label(p.status)}</Pill> {p.autopay && <Pill tone="info">Saved card</Pill>}</p>
                    <p className="mt-0.5 text-sm text-muted-foreground">
                      {p.contact_name ?? "No contact"} · paid {fmtMoney(p.paid_minor, p.currency)} of {fmtMoney(p.total_minor, p.currency)}
                      {next && open && ` · next ${fmtMoney(next.due_minor, p.currency)} on ${fmtDate(next.due_at)}`}
                      {next?.error && next.error !== "awaiting_payment" && ` · ${next.error.replace(/_/g, " ")}`}
                    </p>
                  </div>
                  {canEdit && <div className="flex flex-wrap gap-2">
                    {p.status !== "completed" && p.status !== "cancelled" && <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={() => void act(p.id, async () => copy((await planAct(p.id, { action: "link" })).url ?? ""))}><Copy className="h-3.5 w-3.5" aria-hidden /> Copy link</Button>}
                    {open && p.autopay && <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={() => void act(p.id, async () => `Charge result: ${(await planAct(p.id, { action: "retry" })).outcome?.replace(/_/g, " ") ?? "done"}.`)}>Charge due now</Button>}
                    {open && p.autopay && (
                      <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={() => void (async () => {
                        if (await confirmDialog({ title: "Charge the rest now?", body: `${fmtMoney(p.remaining_minor, p.currency)} is charged to the saved card. Only do this when the customer asked for it.`, confirmLabel: "Charge" })) await act(p.id, async () => { await planAct(p.id, { action: "pay_off" }); return "The plan is paid off."; });
                      })()}>Pay off</Button>
                    )}
                    {p.status !== "completed" && p.status !== "cancelled" && (
                      <Button size="sm" variant="ghost" touch disabled={busy !== null} onClick={() => void (async () => {
                        if (await confirmDialog({ title: "Cancel this plan?", body: "Payments already made stay on the invoice. What is left is due now.", confirmLabel: "Cancel plan", tone: "danger" })) await act(p.id, async () => { await planAct(p.id, { action: "cancel" }); return "Plan cancelled."; });
                      })()}>Cancel plan</Button>
                    )}
                  </div>}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="deposits-h">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 id="deposits-h" className="text-sm font-semibold">Deposits</h2>
          {canEdit && <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" touch onClick={() => setService(true)}><Settings2 className="h-3.5 w-3.5" aria-hidden /> Deposits by service</Button>
            <Button size="sm" variant="outline" touch onClick={() => setCreate("deposit")}><Plus className="h-3.5 w-3.5" aria-hidden /> Ask for a deposit</Button>
          </div>}
        </div>
        {deposits.length === 0 ? (
          <Empty icon={<PiggyBank className="h-5 w-5" />} title="No deposits" text="Set deposit terms on a booking type, a quote or a service. A deposit is held for the customer until you have earned it." />
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {deposits.map((d) => (
              <li key={d.id} className="flex flex-col gap-3 px-4 py-3 lg:flex-row lg:items-center lg:justify-between" aria-busy={busy === d.id || undefined}>
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-sm"><span className="font-medium">{d.label}</span> <Pill tone={TONE[d.status] ?? "neutral"}>{label(d.status)}</Pill></p>
                  <p className="mt-0.5 text-sm text-muted-foreground">
                    {d.contact_name ?? "No contact"} · {fmtMoney(d.amount_minor, d.currency)}
                    {d.applied_minor > 0 && ` · ${fmtMoney(d.applied_minor, d.currency)} on an invoice`}
                    {d.refunded_minor > 0 && ` · ${fmtMoney(d.refunded_minor, d.currency)} refunded`}
                    {d.forfeited_minor > 0 && ` · ${fmtMoney(d.forfeited_minor, d.currency)} kept`}
                    {` · ${d.refundable ? (d.cutoff_hours > 0 ? `refundable up to ${d.cutoff_hours} h before` : "refundable") : "not refundable"}`}
                  </p>
                </div>
                {canEdit && <div className="flex flex-wrap gap-2">
                  {d.status === "pending" && (
                    <>
                      <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={() => void act(d.id, async () => copy((await depAct(d.id, { action: "link" })).url ?? ""))}><Copy className="h-3.5 w-3.5" aria-hidden /> Copy link</Button>
                      <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={() => void (async () => {
                        if (await confirmDialog({ title: "Record this deposit as paid?", body: `${fmtMoney(d.amount_minor, d.currency)} received in cash.`, confirmLabel: "Record" })) await act(d.id, async () => { await depAct(d.id, { action: "record", method: "cash" }); return "Deposit recorded."; });
                      })()}>Paid in cash</Button>
                      <Button size="sm" variant="ghost" touch disabled={busy !== null} onClick={() => void (async () => {
                        if (await confirmDialog({ title: "Cancel this deposit request?", body: "The customer can no longer pay it through its link.", confirmLabel: "Cancel request", cancelLabel: "Keep it", tone: "danger" })) await act(d.id, async () => { await depAct(d.id, { action: "cancel" }); return "Deposit request cancelled."; });
                      })()}>Cancel request</Button>
                    </>
                  )}
                  {d.status === "held" && (
                    <>
                      <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={() => {
                        // One key per opened dialog: trying again after a lost answer gets the first result, not a second refund.
                        const requestKey = crypto.randomUUID();
                        setAsk({ title: "Refund deposit", submit: "Refund", amount: { label: "Amount", value: d.remaining_minor, max: d.remaining_minor, currency: d.currency }, run: async (v) => { await depAct(d.id, { action: "refund", amount_minor: v.amount, reason: v.reason, request_key: requestKey }); return "Deposit refunded."; } });
                      }}>Refund</Button>
                      <Button size="sm" variant="ghost" touch disabled={busy !== null} onClick={() => setAsk({ title: "Keep this deposit", submit: "Keep deposit", danger: true, run: async (v) => { await depAct(d.id, { action: "forfeit", reason: v.reason }); return "Deposit kept."; } })}>Keep deposit</Button>
                    </>
                  )}
                  {d.status === "refunding" && (
                    <>
                      <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={() => void act(d.id, async () => { await depAct(d.id, { action: "resolve", outcome: "refunded" }); return "Marked as refunded."; })}>It was refunded</Button>
                      <Button size="sm" variant="ghost" touch disabled={busy !== null} onClick={() => void act(d.id, async () => { await depAct(d.id, { action: "resolve", outcome: "not_refunded" }); return "Deposit is held again."; })}>It was not</Button>
                    </>
                  )}
                </div>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="cards-h">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 id="cards-h" className="text-sm font-semibold">Saved cards</h2>
          {canEdit && canSave && <Button size="sm" variant="outline" touch onClick={() => setCreate("card")}><Plus className="h-3.5 w-3.5" aria-hidden /> Ask for a card</Button>}
        </div>
        {methods.length === 0 ? (
          <Empty icon={<CreditCard className="h-5 w-5" />} title="No saved cards" text="Ask for a card on a booking type, or send one customer a link. They agree to a maximum before it is saved." />
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {methods.map((m) => (
              <li key={m.id} className="flex flex-col gap-3 px-4 py-3 lg:flex-row lg:items-center lg:justify-between" aria-busy={busy === m.id || undefined}>
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-sm"><span className="font-medium">{m.contact_name ?? "Customer"}</span> <Pill tone={TONE[m.status] ?? "neutral"}>{label(m.status)}</Pill> {m.purpose === "payment_plan" && <Pill tone="info">Payment plan</Pill>}</p>
                  <p className="mt-0.5 text-sm text-muted-foreground">
                    {m.label ?? "No card yet"} · up to {fmtMoney(m.max_charge_minor, m.currency)}{m.charged_minor > 0 && ` · charged ${fmtMoney(m.charged_minor, m.currency)}`}{m.consent_at && ` · agreed ${fmtDate(m.consent_at)}`}
                  </p>
                </div>
                {canEdit && <div className="flex flex-wrap gap-2">
                  {m.status === "active" && m.purpose === "card_on_file" && m.available_minor > 0 && (
                    <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={() => setAsk({ title: `Charge ${m.contact_name ?? "customer"}`, submit: "Charge card", kinds: true, amount: { label: "Amount", value: m.available_minor, max: m.available_minor, currency: m.currency }, run: cardChargeRequest((body) => api(`/api/payment-plans/cards/${m.id}`, { method: "POST", body: JSON.stringify(body) }), undefined, m.id) })}>Charge</Button>
                  )}
                  {m.status !== "removed" && (
                    <Button size="sm" variant="ghost" touch disabled={busy !== null} onClick={() => void (async () => {
                      if (await confirmDialog({ title: "Remove this card?", body: "It cannot be charged again.", confirmLabel: "Remove", tone: "danger" })) await act(m.id, async () => { await api(`/api/payment-plans/cards/${m.id}`, { method: "POST", body: JSON.stringify({ action: "remove" }) }); return "Card removed."; });
                    })()}>Remove</Button>
                  )}
                </div>}
              </li>
            ))}
          </ul>
        )}
        {charges.length > 0 && (
          <ul className="mt-3 space-y-1 text-sm text-muted-foreground" aria-label="Card charges">
            {charges.slice(0, 10).map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-2"><Pill tone={TONE[c.status] ?? "neutral"}>{label(c.status)}</Pill> {fmtMoney(c.amount_minor, c.currency)} · {c.reason} · {fmtDate(c.created_at)}{c.error ? ` · ${c.error.replace(/_/g, " ")}` : ""}</li>
            ))}
          </ul>
        )}
      </section>

      {ask && <AskDialog ask={ask} onClose={(tried) => { setAsk(null); if (tried) void load(); }} onDone={(msg) => { setAsk(null); onNotice({ tone: "success", text: msg }); onChanged(); void load(); }} />}
      {create && <RequestDialog kind={create} onClose={() => setCreate(null)} onDone={(msg) => { setCreate(null); onNotice({ tone: "success", text: msg }); void load(); }} />}
      {service && <ServiceRules onClose={() => setService(false)} onNotice={onNotice} />}
    </div>
  );
}

function AskDialog({ ask, onClose, onDone }: { ask: Ask; onClose: (tried: boolean) => void; onDone: (msg: string) => void }) {
  const [reason, setReason] = useState("");
  const [kind, setKind] = useState("no_show");
  const [amount, setAmount] = useState(ask.amount ? fromMinor(ask.amount.value, ask.amount.currency) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [repeat, setRepeat] = useState<RepeatChargeError | null>(null);
  // A change makes it a different charge, so an earlier yes or question no longer applies.
  useEffect(() => setRepeat(null), [amount, reason, kind]);
  const minor = ask.amount ? toMinor(amount, ask.amount.currency) : 0;
  const bad = ask.amount ? minor <= 0 || minor > ask.amount.max : false;
  async function go() {
    setBusy(true);
    setTried(true);
    setError(null);
    try {
      onDone(await ask.run({ reason: reason.trim(), amount: minor, kind, confirmRepeatOf: repeat?.previousId }));
    } catch (e) {
      if (e instanceof RepeatChargeError) setRepeat(e);
      else setError(e instanceof Error ? e.message : "Action failed.");
      setBusy(false);
    }
  }
  return (
    <Dialog title={ask.title} onClose={() => onClose(tried)}>
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      <div className="space-y-3">
        {ask.kinds && (
          <Field label="What for" hint="A missed appointment or late cancellation is charged once per appointment.">
            <Select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="no_show">Missed appointment</option>
              <option value="late_cancel">Late cancellation</option>
              <option value="other">Other agreed fee</option>
            </Select>
          </Field>
        )}
        {ask.amount && <Field label={`${ask.amount.label} (${ask.amount.currency})`} hint={`Up to ${fmtMoney(ask.amount.max, ask.amount.currency)}`} error={bad ? "Outside the allowed amount" : null}><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>}
        <Field label="Reason" required hint="Kept in the audit log."><Textarea rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {repeat && <p role="alert" className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">This customer was already charged this amount for this reason on {new Date(repeat.chargedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}. Charge it again?</p>}
        <DialogFooter>
          <Button variant="outline" touch onClick={() => onClose(tried)}>Cancel</Button>
          <Button touch variant={ask.danger ? "destructive" : "default"} disabled={busy || bad || reason.trim().length < 3} onClick={() => void go()}>{busy && spinner} {repeat ? "Charge again" : ask.submit}</Button>
        </DialogFooter>
      </div>
    </Dialog>
  );
}

function RequestDialog({ kind, onClose, onDone }: { kind: "deposit" | "card"; onClose: () => void; onDone: (msg: string) => void }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState(workspaceCurrency);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    if (!customer) return;
    setBusy(true);
    setError(null);
    try {
      const r =
        kind === "deposit"
          ? await api<{ url: string }>("/api/payment-plans/deposits", { method: "POST", body: JSON.stringify({ contact_id: customer.id, label: name.trim(), amount_minor: toMinor(amount, currency), currency }) })
          : await api<{ url: string }>("/api/payment-plans/cards", { method: "POST", body: JSON.stringify({ contact_id: customer.id, max_charge_minor: toMinor(amount, currency), currency }) });
      onDone(`Sent to the customer. Link: ${r.url}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send.");
      setBusy(false);
    }
  }
  return (
    <Dialog title={kind === "deposit" ? "Ask for a deposit" : "Ask for a saved card"} onClose={onClose}>
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      <div className="space-y-3">
        <Field label="Customer" required>
          <CustomerPicker value={customer} onChange={setCustomer} />
        </Field>
        {kind === "deposit" && <Field label="What for" required><Input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder="Kitchen refit" /></Field>}
        <div className="grid grid-cols-[1fr_6rem] gap-3">
          <Field label={kind === "deposit" ? "Amount" : "Most you may charge in total"} required><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="Currency"><Input value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} /></Field>
        </div>
        <DialogFooter>
          <Button variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button touch disabled={busy || !customer || toMinor(amount, currency) <= 0 || (kind === "deposit" && !name.trim())} onClick={() => void go()}>{busy && spinner} Send</Button>
        </DialogFooter>
      </div>
    </Dialog>
  );
}

function ServiceRules({ onClose, onNotice }: { onClose: () => void; onNotice: (n: Notice) => void }) {
  const [products, setProducts] = useState<Product[] | null>(null);
  const [pick, setPick] = useState("");
  useEffect(() => {
    api<{ products: Product[] }>("/api/products?limit=200").then((r) => setProducts((r.products ?? []).filter((p) => p.kind === "service"))).catch(() => setProducts([]));
  }, []);
  const chosen = products?.find((p) => p.id === pick);
  if (chosen) return <PaymentRuleDialog kind="service" targetId={chosen.id} title={chosen.name} currency={chosen.currency} onClose={() => setPick("")} onSaved={(m) => { onNotice({ tone: "success", text: m }); onClose(); }} />;
  return (
    <Dialog title="Deposits by service" onClose={onClose}>
      {!products ? <Loading label="Loading services…" /> : products.length === 0 ? (
        <p className="text-sm text-muted-foreground">Add services to your pricebook first.</p>
      ) : (
        <Field label="Service" hint="Quotes with this service ask for its deposit unless the quote has its own terms.">
          <Select value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Choose a service</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
      )}
    </Dialog>
  );
}
