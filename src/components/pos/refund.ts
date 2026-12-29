import { allocateRefund, refundAmounts } from "@/lib/pos/cart";
import type { SaleDTO, SaleLine } from "@/lib/pos/sales";
import { formatMoney } from "@/lib/money/items.shared";
import { METHOD_LABEL } from "./api";

/** Refund and void rules the till shows before it asks the server (the server works everything out again). */

export type RefundableSale = Pick<SaleDTO, "items" | "status" | "total_minor" | "refunded_minor" | "payments" | "session_id">;

/** Units of a line that can still come back. A gift card is dealt with under Engagement, never here. */
export function refundableQty(line: Pick<SaleLine, "qty" | "refunded_qty" | "gift_card">): number {
  return line.gift_card ? 0 : Math.max(0, line.qty - line.refunded_qty);
}

export function canRefund(sale: RefundableSale): boolean {
  return (sale.status === "completed" || sale.status === "partially_refunded") && sale.items.some((l) => refundableQty(l) > 0);
}

/** Only a whole sale taken since the till was opened can be voided; afterwards it is refunded. */
export function canVoid(sale: RefundableSale, openSessionId: string | null): boolean {
  return sale.status === "completed" && sale.refunded_minor === 0 && sale.session_id !== null && sale.session_id === openSessionId && !sale.items.some((l) => l.gift_card);
}

export interface RefundPreview {
  lines: Array<{ line: number; qty: number }>;
  amount_minor: number;
  /** Where the money goes back to, in the order the server uses. */
  tenders: Array<{ method: string; amount_minor: number }>;
}

/** What refunding `qty[i]` units of each line gives back. Null when nothing is chosen or it cannot be refunded. */
export function refundPreview(sale: RefundableSale, qty: readonly number[]): RefundPreview | null {
  const lines = sale.items.map((l, line) => ({ line, qty: Math.min(qty[line] ?? 0, refundableQty(l)) })).filter((r) => r.qty > 0);
  if (lines.length === 0) return null;
  try {
    const parts = refundAmounts(sale.items, lines, sale.items.map((l) => l.refunded_qty));
    const left = sale.total_minor - sale.refunded_minor;
    const back = new Map(lines.map((r) => [r.line, r.qty]));
    // Everything back also returns the tip and any cash rounding.
    const full = sale.items.every((l, i) => l.refunded_qty + (back.get(i) ?? 0) >= l.qty);
    const amount_minor = full ? left : Math.min(parts.reduce((s, p) => s + p.amount_minor, 0), left);
    const byMethod = new Map<string, number>();
    for (const t of allocateRefund(amount_minor, sale.payments)) byMethod.set(t.method, (byMethod.get(t.method) ?? 0) + t.amount_minor);
    return { lines, amount_minor, tenders: [...byMethod].map(([method, amount]) => ({ method, amount_minor: amount })) };
  } catch {
    return null;
  }
}

type Money = { method: string; amount_minor: number; /** False when the app tried to return it and could not. */ returned?: boolean };

/** Money of a voided sale: a payment that could not be returned keeps its old status (cash and the terminal are the cashier's). */
export function voidedMoney(payments: SaleDTO["payments"]): Money[] {
  return payments.map((p) => ({ method: p.method, amount_minor: p.amount_minor - p.refunded_minor, returned: p.status === "voided" || p.method === "cash" || p.method === "external" }));
}

export interface MoneyOwed {
  /** The refund it belongs to; null for a void. */
  refund: SaleDTO["refunds"][number] | null;
  money: Money[];
}

/** Money of earlier refunds, or of a void, that did not reach the gift card or card. */
export function moneyOwed(sale: Pick<SaleDTO, "status" | "payments" | "refunds">): MoneyOwed[] {
  const all: MoneyOwed[] = [...sale.refunds.map((refund) => ({ refund, money: refund.tenders })), ...(sale.status === "voided" ? [{ refund: null, money: voidedMoney(sale.payments) }] : [])];
  return all.map((o) => ({ ...o, money: o.money.filter((t) => t.returned === false && t.amount_minor > 0) })).filter((o) => o.money.length > 0);
}

/** What the cashier is told about a new gift card that stands in for one that no longer works. */
export function replacementText(card: { last4: string; code: string | null; amount_minor: number; currency: string }): string {
  const amount = formatMoney(card.amount_minor, card.currency);
  return card.code
    ? `The original card no longer works. Give the customer this new card with ${amount} on it.`
    : `The original card no longer works. ${amount} is on a new card ending ${card.last4}, whose code was already shown. If the customer does not have it, make a new code under Engagement, gift cards.`;
}

/** The id of the refund being sent. It stays the same while the same items are sent again, so a lost answer cannot refund twice. */
export function refundIdFor(last: { key: string; id: string } | null, lines: RefundPreview["lines"], newId: () => string): { key: string; id: string } {
  const key = JSON.stringify(lines);
  return last?.key === key ? last : { key, id: newId() };
}

/**
 * What the cashier has to do with the money: the app only moves gift card balances by itself.
 * Cash is booked against the till that made the sale, so it has to come out of that drawer.
 */
export function giveBack(tenders: readonly Money[], currency: string, sameTill: boolean): string[] {
  return tenders
    .filter((t) => t.amount_minor > 0)
    .map((t) => {
      const amount = formatMoney(t.amount_minor, currency);
      if (t.method === "cash") return sameTill ? `Give back ${amount} in cash from the drawer.` : `This sale was made on another till. Take ${amount} in cash from that till's drawer, not this one.`;
      if (t.method === "external") return `Refund ${amount} on the card terminal too.`;
      if (t.returned === false) return `${amount} could not be returned to: ${(METHOD_LABEL[t.method] ?? t.method).toLowerCase()}. Try again below before the customer leaves.`;
      return `${amount} goes back to: ${(METHOD_LABEL[t.method] ?? t.method).toLowerCase()}.`;
    });
}
