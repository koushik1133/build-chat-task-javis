"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Banknote, CreditCard, Gift, Smartphone, Trash2 } from "lucide-react";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatMoney } from "@/lib/money/items.shared";
import { isAmountDraft, minorToText, quickNotesFor } from "@/lib/money/minor";
import { quickCashAmounts, roundCash, type RoundingRule, type TenderInput, type TenderMethod } from "@/lib/pos/cart";
import { METHOD_LABEL, parseAmount } from "./api";

export interface TenderQuote {
  total_minor: number;
  subtotal_minor: number;
  discount_minor: number;
  tax_minor: number;
  tip_minor: number;
}

const METHODS: Array<{ id: TenderMethod; label: string; Icon: typeof Banknote; online: boolean }> = [
  { id: "cash", label: "Cash", Icon: Banknote, online: false },
  { id: "card", label: "Card", Icon: CreditCard, online: true },
  { id: "external", label: "Card terminal", Icon: Smartphone, online: false },
  { id: "gift_card", label: "Gift card", Icon: Gift, online: true },
];

/**
 * Tender: cash keypad with quick amounts, card, external terminal reference,
 * gift card code, voucher / loyalty points (re-priced on the server) and split.
 */
export function TenderDialog({
  currency,
  quote,
  quoting,
  online,
  rounding,
  busy,
  error,
  allowPoints,
  pointsBalance,
  voucherCodes,
  points,
  onDiscounts,
  onCharge,
  onClose,
}: {
  currency: string;
  quote: TenderQuote | null;
  quoting: boolean;
  online: boolean;
  rounding: RoundingRule;
  busy: boolean;
  error: string | null;
  allowPoints: boolean;
  pointsBalance: number;
  voucherCodes: string[];
  points: number;
  onDiscounts: (codes: string[], points: number) => void;
  onCharge: (tenders: TenderInput[]) => void;
  onClose: () => void;
}) {
  const [tenders, setTenders] = useState<TenderInput[]>([]);
  const [method, setMethod] = useState<TenderMethod>("cash");
  const [amountText, setAmountText] = useState("");
  const [code, setCode] = useState("");
  const [reference, setReference] = useState("");
  const [voucher, setVoucher] = useState("");
  const [pointsText, setPointsText] = useState(points ? String(points) : "");
  const m = useCallback((v: number) => formatMoney(v, currency), [currency]);

  const total = quote?.total_minor ?? 0;
  const nonCash = tenders.filter((t) => t.method !== "cash").reduce((s, t) => s + t.amount_minor, 0);
  const cashIn = tenders.filter((t) => t.method === "cash").reduce((s, t) => s + t.amount_minor, 0);
  const hasCash = tenders.some((t) => t.method === "cash") || method === "cash";
  const due = Math.max(0, total - nonCash);
  const dueRounded = hasCash ? roundCash(due, rounding) : due;
  const remaining = Math.max(0, dueRounded - cashIn);
  const change = Math.max(0, cashIn - dueRounded);
  const quick = useMemo(() => quickCashAmounts(remaining, quickNotesFor(currency)), [remaining, currency]);

  useEffect(() => {
    setAmountText(remaining > 0 ? minorToText(remaining, currency) : "");
  }, [remaining, method, currency]);

  const add = (amount: number | null) => {
    if (amount === null || amount <= 0) return;
    if (method !== "cash" && amount > Math.max(0, total - nonCash)) return;
    if ((method === "gift_card" || method === "store_credit") && !code.trim()) return;
    setTenders((ts) => [...ts, { method, amount_minor: amount, ...(code.trim() && (method === "gift_card" || method === "store_credit") ? { code: code.trim() } : {}), ...(reference.trim() && method === "external" ? { reference: reference.trim() } : {}) }]);
    setCode("");
    setReference("");
  };

  const ready = quote !== null && !quoting && (total === 0 || remaining === 0) && (tenders.length > 0 || total === 0);
  const keypad = (d: string) => {
    setAmountText((t) => {
      if (d === "C") return "";
      if (d === "⌫") return t.slice(0, -1);
      const next = `${t}${d}`;
      return isAmountDraft(next, currency) ? next : t;
    });
  };

  return (
    <Dialog title="Take payment" description={quote ? `Total ${m(total)}` : "Pricing…"} onClose={onClose} size="lg">
      <div className="space-y-4">
        {error && <Banner tone="error">{error}</Banner>}
        {!online && <Banner tone="warn">Offline: only cash and card-terminal payments can be taken. They will sync when the connection is back.</Banner>}
        {quote && (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg border border-border p-3 text-sm sm:grid-cols-4">
            <div><dt className="text-muted-foreground">Subtotal</dt><dd className="tabular-nums">{m(quote.subtotal_minor)}</dd></div>
            <div><dt className="text-muted-foreground">Discounts</dt><dd className="tabular-nums">{quote.discount_minor > 0 && "-"}{m(quote.discount_minor)}</dd></div>
            <div><dt className="text-muted-foreground">Tax</dt><dd className="tabular-nums">{m(quote.tax_minor)}</dd></div>
            <div><dt className="text-muted-foreground">Total</dt><dd className="text-lg font-semibold tabular-nums">{m(total)}</dd></div>
          </dl>
        )}

        <details className="rounded-lg border border-border p-3" open={voucherCodes.length > 0 || points > 0}>
          <summary className="min-h-12 cursor-pointer content-center text-sm font-medium">Voucher or loyalty points</summary>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <label className="flex flex-col text-xs text-muted-foreground" htmlFor="pos-voucher">Voucher code
              <Input id="pos-voucher" value={voucher} onChange={(e) => setVoucher(e.target.value.toUpperCase())} className="h-12 w-40" disabled={!online} />
            </label>
            <Button type="button" variant="outline" className="h-12" disabled={!online || !voucher.trim()} onClick={() => { onDiscounts([...new Set([...voucherCodes, voucher.trim()])], points); setVoucher(""); }}>Apply code</Button>
            {allowPoints && (
              <>
                <label className="flex flex-col text-xs text-muted-foreground" htmlFor="pos-points">Points (balance {pointsBalance})
                  <Input id="pos-points" inputMode="numeric" value={pointsText} onChange={(e) => setPointsText(e.target.value.replace(/\D/g, ""))} className="h-12 w-32" disabled={!online} />
                </label>
                <Button type="button" variant="outline" className="h-12" disabled={!online} onClick={() => onDiscounts(voucherCodes, Number(pointsText) || 0)}>Use points</Button>
              </>
            )}
          </div>
          {voucherCodes.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-2 text-sm">
              {voucherCodes.map((c) => (
                <li key={c} className="flex items-center gap-1 rounded-full bg-secondary px-3 py-1">
                  {c}
                  <button type="button" className="min-h-8 min-w-8" aria-label={`Remove code ${c}`} onClick={() => onDiscounts(voucherCodes.filter((x) => x !== c), points)}>×</button>
                </li>
              ))}
            </ul>
          )}
        </details>

        <div role="radiogroup" aria-label="Payment method" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {METHODS.map(({ id, label, Icon, online: needsNet }) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={method === id}
              disabled={needsNet && !online}
              onClick={() => setMethod(id)}
              className={`flex min-h-14 items-center justify-center gap-2 rounded-lg border text-sm font-medium disabled:opacity-40 ${method === id ? "border-primary bg-primary/10" : "border-border"}`}
            >
              <Icon className="h-5 w-5" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <label className="block text-sm font-medium" htmlFor="pos-amount">{method === "cash" ? "Cash received" : "Amount"}</label>
            <Input id="pos-amount" inputMode="decimal" value={amountText} onChange={(e) => setAmountText(e.target.value)} className="h-12 text-lg tabular-nums" />
            {(method === "gift_card" || method === "store_credit") && (
              <>
                <label className="block text-sm font-medium" htmlFor="pos-gift-code">Gift card code</label>
                <Input id="pos-gift-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" className="h-12" />
              </>
            )}
            {method === "external" && (
              <>
                <label className="block text-sm font-medium" htmlFor="pos-ref">Terminal reference (optional)</label>
                <Input id="pos-ref" value={reference} onChange={(e) => setReference(e.target.value)} className="h-12" />
              </>
            )}
            {method === "cash" && quick.length > 0 && (
              <div className="flex flex-wrap gap-2" aria-label="Quick cash amounts">
                {quick.map((q) => (
                  <Button key={q} type="button" variant="secondary" className="h-12" onClick={() => add(q)}>{m(q)}</Button>
                ))}
              </div>
            )}
            <Button type="button" className="h-12 w-full" disabled={remaining === 0 && method !== "cash"} onClick={() => add(parseAmount(amountText, currency))}>
              Add {METHOD_LABEL[method]}
            </Button>
          </div>
          {method === "cash" && (
            <div className="grid grid-cols-3 gap-2" aria-label="Keypad">
              {["7", "8", "9", "4", "5", "6", "1", "2", "3", ".", "0", "⌫"].map((d) => (
                <button key={d} type="button" className="min-h-12 rounded-lg border border-border text-lg font-medium active:bg-secondary" aria-label={d === "⌫" ? "Delete digit" : d === "." ? "Decimal point" : d} onClick={() => keypad(d)}>{d}</button>
              ))}
            </div>
          )}
        </div>

        {tenders.length > 0 && (
          <ul className="divide-y divide-border rounded-lg border border-border text-sm" aria-label="Payments added">
            {tenders.map((t, i) => (
              <li key={i} className="flex min-h-12 items-center justify-between gap-2 px-3">
                <span>{METHOD_LABEL[t.method]}{t.code ? ` ····${t.code.slice(-4)}` : ""}{t.reference ? ` (${t.reference})` : ""}</span>
                <span className="flex items-center gap-2 tabular-nums">
                  {m(t.amount_minor)}
                  <button type="button" className="min-h-10 min-w-10" aria-label={`Remove ${METHOD_LABEL[t.method]} payment`} onClick={() => setTenders((ts) => ts.filter((_, j) => j !== i))}>
                    <Trash2 className="mx-auto h-4 w-4" aria-hidden="true" />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-sm" aria-live="polite">
          {remaining > 0 ? <>Remaining <strong className="tabular-nums">{m(remaining)}</strong></> : change > 0 ? <>Change due <strong className="text-lg tabular-nums">{m(change)}</strong></> : quote ? "Fully paid" : ""}
          {hasCash && dueRounded !== due ? <span className="ml-2 text-muted-foreground">(cash rounded by {m(dueRounded - due)})</span> : null}
        </p>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" className="h-12" onClick={onClose}>Back</Button>
        <Button type="button" className="h-12 min-w-40" disabled={!ready || busy} onClick={() => onCharge(tenders)}>
          {busy ? "Completing…" : "Complete sale"}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
