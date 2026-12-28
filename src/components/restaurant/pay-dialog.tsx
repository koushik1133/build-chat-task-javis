"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { METHOD_LABEL, PosApiError } from "@/components/pos/api";
import { fmtMinorMoney, minorToText, parseMinor } from "@/lib/money/minor";
import { roundCash, type TenderInput, type TenderMethod } from "@/lib/pos/cart";
import type { BillQuote } from "@/lib/restaurant/bills";
import { nextPart } from "@/lib/restaurant/pure.shared";
import type { BillDTO, TabDTO } from "@/lib/restaurant/tabs";
import { ApprovalFields } from "./tab-drawer";
import { errText, rfetch, type SettingsPayload } from "./shared";

const METHODS: TenderMethod[] = ["cash", "external", "card", "gift_card"];

/** Pay one bill. Equal parts are payments taken one after another; nothing is charged until they add up. */
export function PayDialog({ tab, bill, settings, onClose, onPaid }: { tab: TabDTO; bill: BillDTO; settings: SettingsPayload; onClose: () => void; onPaid: (tab: TabDTO) => void }) {
  const [registerId, setRegisterId] = useState(tab.register_id ?? settings.settings.register_id ?? settings.registers[0]?.id ?? "");
  const [quote, setQuote] = useState<BillQuote | null>(null);
  const [tip, setTip] = useState(0);
  const [tipText, setTipText] = useState("");
  const [discount, setDiscount] = useState("");
  const [voucher, setVoucher] = useState("");
  const [useDeposit, setUseDeposit] = useState(true);
  const [tenders, setTenders] = useState<TenderInput[]>([]);
  const [method, setMethod] = useState<TenderMethod>("external");
  const [amount, setAmount] = useState("");
  const [code, setCode] = useState("");
  const [reference, setReference] = useState("");
  const [approval, setApproval] = useState({ staff_id: "", pin: "" });
  const [needApproval, setNeedApproval] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const money = (v: number) => fmtMinorMoney(v, tab.currency);
  const rounding = settings.registers.find((r) => r.id === registerId)?.rounding ?? null;
  const pct = Number(discount);

  const core = useCallback(
    () => ({ ...(registerId ? { register_id: registerId } : {}), tip_minor: tip, ...(pct > 0 ? { cart_discount: { type: "percent" as const, value: Math.min(100, pct) } } : {}), ...(voucher.trim() ? { voucher_codes: [voucher.trim()] } : {}), ...(useDeposit ? {} : { apply_deposit: false }) }),
    [registerId, tip, pct, voucher, useDeposit]
  );
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      void rfetch<BillQuote>(`/api/restaurant/bills/${bill.id}`, { json: { action: "quote", bill: core() } })
        .then((q) => {
          if (!live) return;
          setQuote(q);
          setError(null);
        })
        .catch((e: unknown) => live && setError(errText(e)));
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [bill.id, core]);

  const due = quote?.due_minor ?? 0;
  const nonCash = tenders.filter((t) => t.method !== "cash").reduce((s, t) => s + t.amount_minor, 0);
  const cash = tenders.filter((t) => t.method === "cash").reduce((s, t) => s + t.amount_minor, 0);
  const left = Math.max(0, due - nonCash);
  const leftRounded = cash > 0 || method === "cash" ? roundCash(left, rounding) : left;
  const remaining = Math.max(0, leftRounded - cash);
  const change = Math.max(0, cash - leftRounded);
  const taken = tenders.map((t) => t.amount_minor);
  const suggested = bill.parts > 1 ? Math.min(remaining, nextPart(due, bill.parts, taken)) : remaining;
  useEffect(() => {
    setAmount(suggested > 0 ? minorToText(suggested, tab.currency) : "");
  }, [suggested, tab.currency]);

  function add() {
    const v = parseMinor(amount, tab.currency);
    if (v === null || v <= 0) return setError("Enter an amount");
    if (method !== "cash" && v > remaining) return setError("That is more than what is left");
    if (method === "gift_card" && !code.trim()) return setError("Enter the gift card code");
    setError(null);
    setTenders((t) => [...t, { method, amount_minor: v, ...(method === "gift_card" ? { code: code.trim() } : {}), ...(method === "external" && reference.trim() ? { reference: reference.trim() } : {}) }]);
    setCode("");
    setReference("");
  }

  async function pay() {
    setBusy(true);
    setError(null);
    try {
      const r = await rfetch<{ tab: TabDTO }>(`/api/restaurant/bills/${bill.id}`, { json: { action: "pay", bill: { ...core(), tenders, ...(approval.staff_id && approval.pin.length >= 4 ? { approval } : {}) } } });
      onPaid(r.tab);
    } catch (e) {
      if (e instanceof PosApiError && e.code === "approval_required") setNeedApproval(true);
      setError(errText(e));
      setBusy(false);
    }
  }

  return (
    <Dialog title={`Pay ${bill.label}`} description={quote ? `Total ${money(quote.totals.total_minor)}` : undefined} onClose={onClose} size="lg">
      <div className="space-y-4">
        {error && <Banner tone="error">{error}</Banner>}
        {quote && !quote.session_open && <Banner tone="warn">This till is closed. <Link href="/pos" className="font-medium underline underline-offset-4">Open it in Point of sale</Link> before taking payment.</Banner>}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Till"><Select value={registerId} onChange={(e) => setRegisterId(e.target.value)}>{settings.registers.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
          <Field label="Discount (%)"><Input inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value.replace(/[^\d.]/g, ""))} /></Field>
          <Field label="Voucher"><Input value={voucher} maxLength={40} onChange={(e) => setVoucher(e.target.value.toUpperCase())} /></Field>
        </div>
        {!quote ? (error ? null : <Loading label="Pricing…" />) : (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg border border-border p-3 text-sm sm:grid-cols-5">
            <div><dt className="text-muted-foreground">Items</dt><dd className="tabular-nums">{money(quote.totals.subtotal_minor)}</dd></div>
            <div><dt className="text-muted-foreground">Discounts</dt><dd className="tabular-nums">{money(-quote.totals.discount_minor)}</dd></div>
            <div><dt className="text-muted-foreground">Tax</dt><dd className="tabular-nums">{money(quote.totals.tax_minor)}</dd></div>
            <div><dt className="text-muted-foreground">Tip</dt><dd className="tabular-nums">{money(quote.totals.tip_minor)}</dd></div>
            <div><dt className="text-muted-foreground">To pay</dt><dd className="text-lg font-semibold tabular-nums">{money(due)}</dd></div>
          </dl>
        )}
        {quote && (quote.deposit_minor > 0 || !useDeposit) && <Checkbox label={`Use the deposit${useDeposit ? ` (${money(quote.deposit_minor)})` : ""}`} checked={useDeposit} onChange={(e) => setUseDeposit(e.target.checked)} />}
        <fieldset>
          <legend className="mb-1 text-xs font-medium">Tip</legend>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" touch variant={tip === 0 ? "default" : "outline"} onClick={() => { setTip(0); setTipText(""); }}>None</Button>
            {settings.settings.tip_presets.map((p) => {
              const v = quote ? Math.round(((quote.totals.total_minor - quote.totals.tip_minor) * p) / 100) : 0;
              return <Button key={p} type="button" size="sm" touch variant={tip > 0 && tip === v ? "default" : "outline"} disabled={!quote} onClick={() => { setTip(v); setTipText(minorToText(v, tab.currency)); }}>{p}%</Button>;
            })}
            <Input aria-label="Tip amount" inputMode="decimal" className="w-28" value={tipText} onChange={(e) => setTipText(e.target.value)} onBlur={() => setTip(Math.max(0, parseMinor(tipText || "0", tab.currency) ?? 0))} />
          </div>
        </fieldset>
        <div className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
          <Field label="Paid with"><Select value={method} onChange={(e) => setMethod(e.target.value as TenderMethod)}>{METHODS.map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}</Select></Field>
          <Field label={bill.parts > 1 ? `Amount (part ${Math.min(tenders.length + 1, bill.parts)} of ${bill.parts})` : "Amount"}><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className="tabular-nums" /></Field>
          {method === "gift_card" ? <Field label="Gift card code"><Input autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} /></Field> : method === "external" ? <Field label="Terminal reference"><Input value={reference} maxLength={120} onChange={(e) => setReference(e.target.value)} /></Field> : <span />}
          <Button data-creates type="button" variant="outline" touch disabled={!quote || remaining === 0} onClick={add}>Add payment</Button>
        </div>
        {tenders.length > 0 && (
          <ul className="divide-y divide-border rounded-lg border border-border text-sm" aria-label="Payments added">
            {tenders.map((t, i) => (
              <li key={i} className="flex min-h-11 items-center justify-between gap-2 px-3"><span>{METHOD_LABEL[t.method]}{t.reference ? ` (${t.reference})` : ""}</span><span className="flex items-center gap-2 tabular-nums">{money(t.amount_minor)}<Button variant="ghost" size="sm" touch aria-label={`Remove ${METHOD_LABEL[t.method]} payment`} onClick={() => setTenders((x) => x.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" aria-hidden /></Button></span></li>
            ))}
          </ul>
        )}
        <p className="text-sm" aria-live="polite">{remaining > 0 ? <>Remaining <strong className="tabular-nums">{money(remaining)}</strong></> : change > 0 ? <>Change due <strong className="tabular-nums">{money(change)}</strong></> : quote ? "Fully paid" : ""}</p>
        {(needApproval || (quote?.approvals.length ?? 0) > 0) && <ApprovalFields staffId={approval.staff_id} pin={approval.pin} onChange={setApproval} />}
      </div>
      <DialogFooter>
        <Button variant="outline" touch onClick={onClose}>Cancel</Button>
        <Button touch disabled={busy || !quote || !quote.session_open || remaining > 0} onClick={() => void pay()}>{busy ? "Paying…" : "Complete payment"}</Button>
      </DialogFooter>
    </Dialog>
  );
}
