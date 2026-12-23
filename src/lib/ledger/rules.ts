import { expenseAccountKey } from "./chart";
import { round, roundSigned, UnbalancedEntryError, type AccountKey, type RuleEntry, type RuleLine } from "./types";

/**
 * Posting rules (pure): business document → balanced journal lines.
 *
 * Every rule returns a `RuleEntry` whose lines balance in the document
 * currency by construction (the last residual, if any, goes to the rounding
 * account), or `null` when there is nothing to post. Account roles are
 * resolved to real accounts by `postRuleEntry`.
 *
 *   invoice issued      DR receivable            CR revenue per line, CR tax payable per rate
 *                       (gift-card product lines CR gift card liability; negative lines DR discounts / promotions)
 *   payment received    DR bank | clearing | gift card liability      CR receivable
 *   refund              DR receivable            CR bank | clearing | gift card liability
 *   credit note         DR discounts & returns, DR tax payable per rate   CR receivable
 *   expense             DR expense by category, DR input tax          CR bank (employee claims paid personally: CR employee payable)
 *   claim reimbursement DR employee payable      CR bank | payroll payable
 *   supplier bill       DR GRNI (stocked PO lines) | purchases, DR input tax   CR payable
 *   bill payment        DR payable               CR bank
 *   stock receipt       DR inventory             CR GRNI (PO) | equity (opening stock) | inventory adjustments (manual)
 *   stock consumption   DR cost of goods sold    CR inventory   (weighted average cost; customer returns mirror it)
 *   production          components out / finished goods in move through inventory adjustments
 *   gift card (manual)  DR promotions            CR gift card liability; expiry releases it to other income
 *   payroll             DR payroll expense       CR payroll payable
 *   sales commission    approved DR payroll expense CR payroll payable; paid DR payroll payable CR bank
 *   gift card (void)    the remaining balance leaves the liability: to other income when it was sold, against promotions when it was given
 *   till cash           float and pay-in DR till cash CR bank; pay-out DR expense CR till cash; safe drop DR bank CR till cash; count over/short against cash over and short
 *   POS sale            DR till cash | clearing | gift card liability per tender   CR revenue, tax payable, tips, cash rounding
 *   POS refund          DR discounts & returns, DR tax payable               CR the tenders refunded
 *   deposit             received DR bank | clearing CR customer deposits; refunded mirrors it; kept (forfeited) DR customer deposits CR other income;
 *                       used on an invoice it is a payment with provider `deposit` (DR customer deposits CR receivable)
 *   donation            DR bank | clearing       CR revenue   (mirror on refund)
 *   depreciation        DR depreciation          CR accumulated depreciation (month end)
 *   FX settlement       receivable relieved at the invoice rate, cash at the payment rate, difference to FX gain/loss
 */

export const sumDebit = (lines: ReadonlyArray<{ debit: number }>): number => lines.reduce((a, l) => a + l.debit, 0);
export const sumCredit = (lines: ReadonlyArray<{ credit: number }>): number => lines.reduce((a, l) => a + l.credit, 0);

export function isBalanced(lines: ReadonlyArray<{ debit: number; credit: number }>): boolean {
  return sumDebit(lines) === sumCredit(lines);
}

/** Throws unless every amount is a non-negative integer, no line has both sides and the entry balances. */
export function assertBalanced(lines: ReadonlyArray<{ debit: number; credit: number; base_debit?: number; base_credit?: number }>): void {
  if (lines.length < 2) throw new UnbalancedEntryError(sumDebit(lines), sumCredit(lines));
  for (const l of lines) {
    if (!Number.isInteger(l.debit) || !Number.isInteger(l.credit) || l.debit < 0 || l.credit < 0) throw new UnbalancedEntryError(sumDebit(lines), sumCredit(lines));
    if (l.debit > 0 && l.credit > 0) throw new UnbalancedEntryError(sumDebit(lines), sumCredit(lines));
  }
  const d = sumDebit(lines);
  const c = sumCredit(lines);
  if (d !== c) throw new UnbalancedEntryError(d, c);
  if (d === 0 && !lines.some((l) => (l.base_debit ?? 0) !== 0 || (l.base_credit ?? 0) !== 0)) throw new UnbalancedEntryError(0, 0);
}

/** Signed helper: a positive amount lands on `side`, a negative one on the opposite side. Zero → null. */
function line(account: AccountKey, side: "debit" | "credit", amount: number, extra: Partial<RuleLine> = {}): RuleLine | null {
  if (!amount) return null;
  const flip = amount < 0;
  const abs = Math.abs(amount);
  const debit = (side === "debit") !== flip ? abs : 0;
  return { account, debit, credit: debit ? 0 : abs, ...extra };
}

function compact(lines: Array<RuleLine | null>): RuleLine[] {
  return lines.filter((l): l is RuleLine => l !== null);
}

/** Append the rounding residual so the lines always balance. */
function balanced(lines: RuleLine[]): RuleLine[] {
  const diff = sumDebit(lines) - sumCredit(lines);
  if (diff !== 0) {
    const r = line("rounding", "credit", diff, { memo: "Rounding" });
    if (r) lines.push(r);
  }
  return lines;
}

/**
 * Scale `amounts` so they sum to `target` (integers, residual on the largest
 * line). Used when line nets must be backed out of tax-inclusive prices.
 */
export function scaleTo(amounts: readonly number[], target: number): number[] {
  const sum = amounts.reduce((a, b) => a + b, 0);
  if (amounts.length === 0) return [];
  if (sum === target) return [...amounts];
  if (sum === 0) {
    const out = amounts.map(() => 0);
    out[0] = target;
    return out;
  }
  const out = amounts.map((a) => roundSigned((a * target) / sum));
  const residual = target - out.reduce((a, b) => a + b, 0);
  if (residual !== 0) {
    let idx = 0;
    for (let i = 1; i < out.length; i++) if (Math.abs(out[i]) > Math.abs(out[idx])) idx = i;
    out[idx] += residual;
  }
  return out;
}

export interface TaxPart {
  rate_id: string | null;
  name: string;
  tax_minor: number;
}

/** One line per tax rate; a missing/short breakdown is topped up so the lines sum to `taxMinor`. */
function taxLines(account: AccountKey, side: "debit" | "credit", taxMinor: number, breakdown: readonly TaxPart[]): RuleLine[] {
  const out: RuleLine[] = [];
  let seen = 0;
  for (const b of breakdown) {
    const l = line(account, side, b.tax_minor, { memo: b.name, tax_rate_id: b.rate_id });
    if (l) out.push(l);
    seen += b.tax_minor;
  }
  const rest = line(account, side, taxMinor - seen, { memo: breakdown.length ? "Tax adjustment" : "Tax" });
  if (rest) out.push(rest);
  return out;
}

/* ─── sales ────────────────────────────────────────────────────────────── */

export type SalesLineKind = "revenue" | "gift_card" | "discount" | "loyalty" | "deposit" | "levy";

export interface InvoiceForPosting {
  id: string;
  number: string;
  date: string;
  currency: string;
  contact_id?: string | null;
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  /** `amount_minor` is qty × unit price as entered (gross when prices include tax). */
  lines: Array<{ description: string; amount_minor: number; kind?: SalesLineKind }>;
  breakdown: TaxPart[];
}

const SALES_ACCOUNT: Record<SalesLineKind, AccountKey> = { revenue: "revenue", gift_card: "gift_card_liability", discount: "discounts", loyalty: "promotions", deposit: "deposits_held", levy: "tax_payable" };

/** Loyalty points redeemed against a sale are a promotion cost (no points liability is accrued when they are earned). */
export function loyaltyRedemptionLine(valueMinor: number, memo = "Loyalty points redeemed"): RuleLine | null {
  return line("promotions", "debit", Math.abs(valueMinor), { memo });
}

export function invoiceIssueEntry(inv: InvoiceForPosting): RuleEntry | null {
  if (inv.total_minor === 0 && inv.subtotal_minor === 0 && inv.tax_minor === 0) return null;
  // Deposits and levies carry no tax: they keep their exact amount, and only the other lines are backed out of inclusive prices.
  const exact = inv.lines.map((l) => l.kind === "deposit" || l.kind === "levy");
  const fixed = inv.lines.reduce((a, l, i) => a + (exact[i] ? l.amount_minor : 0), 0);
  const scaled = scaleTo(inv.lines.filter((_, i) => !exact[i]).map((l) => l.amount_minor), inv.subtotal_minor - fixed);
  const nets = inv.lines.map((l, i) => (exact[i] ? l.amount_minor : scaled.shift() ?? 0));
  const lines: Array<RuleLine | null> = [line("ar", "debit", inv.total_minor, { memo: `Invoice ${inv.number}`, contact_id: inv.contact_id ?? null })];
  if (inv.lines.length === 0) lines.push(line("revenue", "credit", inv.subtotal_minor, { memo: `Invoice ${inv.number}` }));
  inv.lines.forEach((l, i) => {
    const net = nets[i];
    const kind: SalesLineKind = l.kind ?? (net < 0 ? "discount" : "revenue");
    const memo = l.description.slice(0, 200);
    if (kind === "loyalty" && net < 0) lines.push(loyaltyRedemptionLine(net, memo));
    else lines.push(line(SALES_ACCOUNT[kind], "credit", net, { memo }));
  });
  lines.push(...taxLines("tax_payable", "credit", inv.tax_minor, inv.breakdown));
  return {
    source_kind: "invoice", source_id: inv.id, source_event_id: "issue", entry_date: inv.date, currency: inv.currency,
    memo: `Invoice ${inv.number}`, lines: balanced(compact(lines)),
  };
}

export interface CreditNoteForPosting {
  id: string;
  number: string;
  date: string;
  currency: string;
  contact_id?: string | null;
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  breakdown: TaxPart[];
}

export function creditNoteEntry(cn: CreditNoteForPosting): RuleEntry | null {
  if (cn.total_minor === 0) return null;
  const lines = compact([
    line("discounts", "debit", cn.subtotal_minor, { memo: `Credit note ${cn.number}` }),
    ...taxLines("tax_payable", "debit", cn.tax_minor, cn.breakdown),
    line("ar", "credit", cn.total_minor, { memo: `Credit note ${cn.number}`, contact_id: cn.contact_id ?? null }),
  ]);
  return { source_kind: "credit_note", source_id: cn.id, source_event_id: "issue", entry_date: cn.date, currency: cn.currency, memo: `Credit note ${cn.number}`, lines: balanced(lines) };
}

/** Where customer money lands: gift-card payments relieve the liability, manual receipts hit the bank, gateways the clearing account. */
export function cashAccountFor(provider: string | null | undefined): AccountKey {
  const p = (provider ?? "").toLowerCase();
  if (p === "gift_card") return "gift_card_liability";
  if (p === "deposit") return "customer_deposits";
  if (p === "security_deposit") return "deposits_held";
  if (p === "manual" || p === "bank" || p === "cash" || p === "") return "bank";
  return "clearing";
}

export interface FxRates {
  /** Base units per 1 document unit when the receivable was booked. */
  bookedRate: number;
  /** Base units per 1 document unit today. */
  settleRate: number;
}

/**
 * Settlement lines with realised FX: the receivable (or payable) is relieved at
 * the rate it was booked at, cash moves at today's rate, and the base-currency
 * difference is a gain (credit) or loss (debit) on a base-only line.
 */
export function settlementLines(opts: { cash: AccountKey; party: AccountKey; amount: number; direction: "receipt" | "refund" | "pay"; fx?: FxRates | null; memo: string; contact_id?: string | null }): RuleLine[] {
  const { amount } = opts;
  if (amount <= 0) return [];
  // receipt: DR cash / CR receivable. refund + supplier payment: DR party / CR cash.
  const cashSide: "debit" | "credit" = opts.direction === "receipt" ? "debit" : "credit";
  const partySide: "debit" | "credit" = cashSide === "debit" ? "credit" : "debit";
  const cash: RuleLine = { account: opts.cash, debit: cashSide === "debit" ? amount : 0, credit: cashSide === "credit" ? amount : 0, memo: opts.memo };
  const party: RuleLine = { account: opts.party, debit: partySide === "debit" ? amount : 0, credit: partySide === "credit" ? amount : 0, memo: opts.memo, contact_id: opts.contact_id ?? null };
  const fx = opts.fx;
  if (!fx || fx.bookedRate === fx.settleRate) return [cash, party];
  const cashBase = round(amount * fx.settleRate);
  const partyBase = round(amount * fx.bookedRate);
  if (cashSide === "debit") {
    cash.base_debit = cashBase; cash.base_credit = 0;
    party.base_debit = 0; party.base_credit = partyBase;
  } else {
    cash.base_debit = 0; cash.base_credit = cashBase;
    party.base_debit = partyBase; party.base_credit = 0;
  }
  const out = [cash, party];
  const diff = (cash.base_debit - cash.base_credit) + (party.base_debit - party.base_credit); // > 0 → debits exceed → gain to credit
  if (diff !== 0) {
    out.push({ account: "fx_gain_loss", debit: 0, credit: 0, base_debit: diff < 0 ? -diff : 0, base_credit: diff > 0 ? diff : 0, memo: diff > 0 ? "Realised FX gain" : "Realised FX loss" });
  }
  return out;
}

export interface PaymentForPosting {
  id: string;
  invoice_number: string;
  date: string;
  currency: string;
  amount_minor: number;
  provider: string | null;
  contact_id?: string | null;
  fx?: FxRates | null;
}

export function paymentEntry(p: PaymentForPosting): RuleEntry | null {
  if (p.amount_minor <= 0) return null;
  const memo = `Payment on ${p.invoice_number}${p.provider ? ` (${p.provider})` : ""}`;
  return {
    source_kind: "payment", source_id: p.id, source_event_id: "", entry_date: p.date, currency: p.currency, memo,
    lines: settlementLines({ cash: cashAccountFor(p.provider), party: "ar", amount: p.amount_minor, direction: "receipt", fx: p.fx, memo, contact_id: p.contact_id }),
  };
}

export interface RefundForPosting extends PaymentForPosting {
  /** Cumulative refunded total on the payment after this refund; makes the posting idempotent. */
  cumulative_minor: number;
  /** Refunded total already in the books: the posting key, so two racing syncs can never both post the same slice. */
  from_minor?: number;
  /** The part of `amount_minor` given back as store credit: owed to the gift card, no money left. */
  store_credit_minor?: number;
}

export function refundEntry(r: RefundForPosting): RuleEntry | null {
  if (r.amount_minor <= 0) return null;
  const memo = `Refund on ${r.invoice_number}${r.provider ? ` (${r.provider})` : ""}`;
  return {
    source_kind: "refund", source_id: r.id, source_event_id: r.from_minor === undefined ? `cum:${r.cumulative_minor}` : `from:${r.from_minor}`, entry_date: r.date, currency: r.currency, memo,
    lines: [
      ...settlementLines({ cash: cashAccountFor(r.provider), party: "ar", amount: r.amount_minor - (r.store_credit_minor ?? 0), direction: "refund", fx: r.fx, memo, contact_id: r.contact_id }),
      ...settlementLines({ cash: "gift_card_liability", party: "ar", amount: r.store_credit_minor ?? 0, direction: "refund", fx: r.fx, memo: `Store credit on ${r.invoice_number}`, contact_id: r.contact_id }),
    ],
  };
}

/* ─── purchases ────────────────────────────────────────────────────────── */

export interface ExpenseForPosting {
  id: string;
  date: string;
  currency: string;
  category: string | null;
  amount_minor: number;
  tax_minor: number;
  vendor?: string | null;
  description?: string | null;
  /** An approved claim line the employee paid for: owed to them until the reimbursement is paid. */
  owed_to_employee?: boolean;
}

export function expenseEntry(e: ExpenseForPosting): RuleEntry | null {
  const total = e.amount_minor + e.tax_minor;
  if (total === 0) return null;
  const memo = `Expense${e.vendor ? ` · ${e.vendor}` : ""}${e.description ? ` · ${e.description}` : ""}`.slice(0, 300);
  const lines = compact([
    line(expenseAccountKey(e.category), "debit", e.amount_minor, { memo }),
    line("tax_receivable", "debit", e.tax_minor, { memo: "Input tax" }),
    line(e.owed_to_employee ? "employee_payable" : "bank", "credit", total, { memo }),
  ]);
  return { source_kind: "expense", source_id: e.id, source_event_id: "", entry_date: e.date, currency: e.currency, memo, lines: balanced(lines) };
}

/**
 * A posted claim line changed hands (a card statement line was matched or unmatched after approval):
 * `owed_minor` > 0 moves the amount onto the employee liability, < 0 takes it back off. `n` numbers the moves.
 */
export function expenseReclassEntry(e: { id: string; date: string; currency: string; owed_minor: number; n: number }): RuleEntry | null {
  if (!e.owed_minor) return null;
  const memo = e.owed_minor > 0 ? "Claim line now owed to the employee" : "Claim line paid by company card";
  return {
    source_kind: "expense_reclass", source_id: e.id, source_event_id: `n:${e.n}`, entry_date: e.date, currency: e.currency, memo,
    lines: compact([line("bank", "debit", e.owed_minor, { memo }), line("employee_payable", "credit", e.owed_minor, { memo })]),
  };
}

/** Reimbursing a claim clears what the books owe the employee. `from_minor` (already cleared) is the posting key, like refunds. */
export function claimPaymentEntry(p: { id: string; title: string; date: string; currency: string; amount_minor: number; from_minor: number; method: string | null; fx?: FxRates | null }): RuleEntry | null {
  if (p.amount_minor <= 0) return null;
  const memo = `Reimbursement: ${p.title}`.slice(0, 300);
  return {
    source_kind: "claim_payment", source_id: p.id, source_event_id: `from:${p.from_minor}`, entry_date: p.date, currency: p.currency, memo,
    lines: settlementLines({ cash: p.method === "payroll" ? "payroll_payable" : "bank", party: "employee_payable", amount: p.amount_minor, direction: "pay", fx: p.fx, memo }),
  };
}

export interface BillForPosting {
  id: string;
  number: string;
  date: string;
  currency: string;
  supplier?: string | null;
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  /** `stocked` lines were (or will be) received into inventory through the purchase order. */
  lines: Array<{ description: string; amount_minor: number; stocked?: boolean }>;
}

export function billEntry(b: BillForPosting): RuleEntry | null {
  if (b.total_minor === 0) return null;
  const nets = scaleTo(b.lines.map((l) => l.amount_minor), b.subtotal_minor);
  const memo = `Bill ${b.number}${b.supplier ? ` · ${b.supplier}` : ""}`;
  const lines: Array<RuleLine | null> = [];
  if (b.lines.length === 0) lines.push(line("purchases", "debit", b.subtotal_minor, { memo }));
  b.lines.forEach((l, i) => lines.push(line(l.stocked ? "grni" : "purchases", "debit", nets[i], { memo: l.description.slice(0, 200) })));
  lines.push(line("tax_receivable", "debit", b.tax_minor, { memo: "Input tax" }));
  lines.push(line("ap", "credit", b.total_minor, { memo }));
  return { source_kind: "bill", source_id: b.id, source_event_id: "issue", entry_date: b.date, currency: b.currency, memo, lines: balanced(compact(lines)) };
}

export function billPaymentEntry(p: { id: string; bill_number: string; date: string; currency: string; amount_minor: number; fx?: FxRates | null }): RuleEntry | null {
  if (p.amount_minor <= 0) return null;
  const memo = `Payment on bill ${p.bill_number}`;
  return {
    source_kind: "bill_payment", source_id: p.id, source_event_id: "", entry_date: p.date, currency: p.currency, memo,
    lines: settlementLines({ cash: "bank", party: "ap", amount: p.amount_minor, direction: "pay", fx: p.fx, memo }),
  };
}

/* ─── inventory ────────────────────────────────────────────────────────── */

export interface StockMovementForPosting {
  id: string;
  kind: string;
  /** Units; `adjust` is signed, `receive` / `consume` are positive. */
  qty: number;
  /** Weighted-average unit cost (receipts: the landed unit cost of that receipt). */
  unit_cost_minor: number;
  currency: string;
  date: string;
  ref_kind?: string | null;
  product_name?: string | null;
}

/** The note a new product's first stock movement carries (lib/inventory/products.ts). */
export const OPENING_STOCK_NOTE = "Opening stock";

/** What a receipt is matched against. Stock already owned when the product was added is the owner's capital, never income. */
function receiptContra(refKind: string | null | undefined): "grni" | "cogs" | "equity" | "inventory_adjustment" {
  if (refKind === "purchase_order") return "grni";
  if (refKind === "opening") return "equity";
  return RETURN_REFS.has(refKind ?? "") ? "cogs" : "inventory_adjustment";
}

/** Receipts that put back goods a sale already expensed (they reverse cost of goods sold). */
const RETURN_REFS: ReadonlySet<string> = new Set(["order", "return", "pos_sale", "pos_refund"]);

export function stockEntry(m: StockMovementForPosting): RuleEntry | null {
  const value = round(Math.abs(m.qty) * m.unit_cost_minor);
  if (!value) return null;
  const what = m.product_name ?? "stock";
  let lines: Array<RuleLine | null>;
  let memo: string;
  if (m.kind === "receive") {
    memo = `Stock received: ${what}`;
    lines = [line("inventory", "debit", value, { memo }), line(receiptContra(m.ref_kind), "credit", value, { memo })];
  } else if (m.kind === "consume") {
    const production = m.ref_kind === "production_order";
    memo = production ? `Issued to production: ${what}` : `Cost of goods sold: ${what}`;
    lines = [line(production ? "inventory_adjustment" : "cogs", "debit", value, { memo }), line("inventory", "credit", value, { memo })];
  } else if (m.kind === "adjust") {
    memo = `Stock adjustment: ${what}`;
    const signed = m.qty < 0 ? -value : value;
    lines = [line("inventory", "debit", signed, { memo }), line("inventory_adjustment", "credit", signed, { memo })];
  } else {
    return null;
  }
  return { source_kind: "stock", source_id: m.id, source_event_id: "", entry_date: m.date, currency: m.currency, memo, lines: compact(lines) };
}

/* ─── gift cards, payroll ──────────────────────────────────────────────── */

export interface GiftCardLedgerForPosting {
  id: string;
  kind: string;
  /** Signed change of the card balance. */
  amount_minor: number;
  currency: string;
  date: string;
  /** Sold through an order/invoice: the sale line already credited the liability. */
  sold: boolean;
}

export function giftCardEntry(g: GiftCardLedgerForPosting): RuleEntry | null {
  if (!g.amount_minor) return null;
  let lines: Array<RuleLine | null>;
  let memo: string;
  if (g.kind === "issue") {
    if (g.sold) return null;
    memo = "Gift card issued (promotional / store credit)";
    lines = [line("promotions", "debit", g.amount_minor, { memo }), line("gift_card_liability", "credit", g.amount_minor, { memo })];
  } else if (g.kind === "adjust") {
    memo = "Gift card balance adjusted";
    lines = [line("promotions", "debit", g.amount_minor, { memo }), line("gift_card_liability", "credit", g.amount_minor, { memo })];
  } else if (g.kind === "expire") {
    memo = "Gift card expired (breakage)";
    const released = Math.abs(g.amount_minor);
    lines = [line("gift_card_liability", "debit", released, { memo }), line("other_income", "credit", released, { memo })];
  } else if (g.kind === "void") {
    // A card that was given away takes its promotion cost back; one that was sold becomes income.
    memo = "Gift card voided (balance released)";
    const released = Math.abs(g.amount_minor);
    lines = [line("gift_card_liability", "debit", released, { memo }), line(g.sold ? "other_income" : "promotions", "credit", released, { memo })];
  } else if (g.kind === "sale_refund") {
    // A sold card's price went back to the buyer: the credit note on the sale is met by the card, not by a discount.
    memo = g.amount_minor < 0 ? "Gift card returned by its buyer" : "Gift card restored";
    const value = Math.abs(g.amount_minor);
    lines = g.amount_minor < 0
      ? [line("gift_card_liability", "debit", value, { memo }), line("discounts", "credit", value, { memo })]
      : [line("discounts", "debit", value, { memo }), line("gift_card_liability", "credit", value, { memo })];
  } else {
    // redeem / refund move through invoice payments (provider gift_card) and are posted there.
    return null;
  }
  return { source_kind: "gift_card", source_id: g.id, source_event_id: "", entry_date: g.date, currency: g.currency, memo, lines: compact(lines) };
}

export function payrollEntry(p: { from: string; to: string; currency: string; gross_minor: number; date?: string }): RuleEntry | null {
  if (p.gross_minor <= 0) return null;
  const memo = `Payroll ${p.from} to ${p.to}`;
  return {
    source_kind: "payroll", source_id: `${p.from}:${p.to}:${p.currency}`, source_event_id: "", entry_date: p.date ?? p.to, currency: p.currency, memo,
    lines: compact([line("payroll_expense", "debit", p.gross_minor, { memo }), line("payroll_payable", "credit", p.gross_minor, { memo })]),
  };
}

/* ─── point of sale ────────────────────────────────────────────────────── */

/** Where a till tender lands: cash in the drawer, cards and terminals in clearing, cards we issued against the liability. */
export function tenderAccount(method: string): AccountKey {
  if (method === "cash") return "cash_drawer";
  if (method === "gift_card" || method === "store_credit") return "gift_card_liability";
  return "clearing";
}

function tenderLines(side: "debit" | "credit", tenders: ReadonlyArray<{ method: string; amount_minor: number }>, memo: string): Array<RuleLine | null> {
  const by = new Map<AccountKey, number>();
  for (const t of tenders) by.set(tenderAccount(t.method), (by.get(tenderAccount(t.method)) ?? 0) + t.amount_minor);
  return [...by].map(([account, amount]) => line(account, side, amount, { memo }));
}

export interface PosSaleForPosting {
  id: string;
  number: string | null;
  date: string;
  currency: string;
  contact_id?: string | null;
  tax_minor: number;
  tip_minor: number;
  rounding_minor: number;
  total_minor: number;
  /** Face value of gift cards sold on the sale: owed to the card holder, not earned, so it is credited to the gift card liability. */
  gift_card_minor?: number;
  breakdown: TaxPart[];
  tenders: ReadonlyArray<{ method: string; amount_minor: number }>;
}

export function posSaleEntry(s: PosSaleForPosting): RuleEntry | null {
  const memo = `POS sale ${s.number ?? s.id.slice(0, 8)}`;
  const net = s.total_minor - s.tax_minor - s.tip_minor - s.rounding_minor;
  // Never more than the sale's own net: a bad figure must not turn revenue negative.
  const giftCards = Math.min(Math.max(Math.round(s.gift_card_minor ?? 0), 0), Math.max(net, 0));
  const lines = compact([
    ...tenderLines("debit", s.tenders, memo),
    line("revenue", "credit", net - giftCards, { memo, contact_id: s.contact_id ?? null }),
    line("gift_card_liability", "credit", giftCards, { memo: `${memo}: gift cards sold`, contact_id: s.contact_id ?? null }),
    ...taxLines("tax_payable", "credit", s.tax_minor, s.breakdown),
    line("other_income", "credit", s.tip_minor, { memo: `${memo}: tips` }),
    line("rounding", "credit", s.rounding_minor, { memo: `${memo}: cash rounding` }),
  ]);
  if (lines.length === 0) return null;
  return { source_kind: "pos_sale", source_id: s.id, source_event_id: "", entry_date: s.date, currency: s.currency, memo, lines: balanced(lines) };
}

export interface PosRefundForPosting {
  id: string;
  sale_number: string | null;
  date: string;
  currency: string;
  amount_minor: number;
  tax_minor: number;
  tenders: ReadonlyArray<{ method: string; amount_minor: number }>;
}

export function posRefundEntry(r: PosRefundForPosting): RuleEntry | null {
  if (r.amount_minor <= 0) return null;
  const memo = `POS refund ${r.sale_number ?? r.id.slice(0, 8)}`;
  const lines = compact([
    line("discounts", "debit", r.amount_minor - r.tax_minor, { memo }),
    line("tax_payable", "debit", r.tax_minor, { memo: "Tax refunded" }),
    ...tenderLines("credit", r.tenders, memo),
  ]);
  return { source_kind: "pos_refund", source_id: r.id, source_event_id: "", entry_date: r.date, currency: r.currency, memo, lines: balanced(lines) };
}

export interface PosCashForPosting {
  id: string;
  kind: string;
  date: string;
  currency: string;
  amount_minor: number;
  reason?: string | null;
}

/** A pay-in, pay-out or safe drop. A pay-in is cash the business put into the till; a drop takes it to the bank. */
export function posCashEntry(c: PosCashForPosting): RuleEntry | null {
  if (c.amount_minor <= 0) return null;
  const what = c.kind === "pay_in" ? "Till pay-in" : c.kind === "pay_out" ? "Till pay-out" : c.kind === "drop" ? "Safe drop" : null;
  if (!what) return null;
  const memo = `${what}${c.reason ? `: ${c.reason}` : ""}`.slice(0, 300);
  const [debit, credit]: [AccountKey, AccountKey] = c.kind === "pay_in" ? ["cash_drawer", "bank"] : c.kind === "pay_out" ? ["exp_general", "cash_drawer"] : ["bank", "cash_drawer"];
  return {
    source_kind: "pos_cash", source_id: c.id, source_event_id: "", entry_date: c.date, currency: c.currency, memo,
    lines: compact([line(debit, "debit", c.amount_minor, { memo }), line(credit, "credit", c.amount_minor, { memo })]),
  };
}

/** Opening a session: the change between the cash the drawer was left with and the new float (the whole float the first time). */
export function posFloatEntry(s: { id: string; register: string | null; date: string; currency: string; delta_minor: number }): RuleEntry | null {
  if (!s.delta_minor) return null;
  const memo = `Till float${s.register ? `: ${s.register}` : ""}`;
  return {
    source_kind: "pos_session", source_id: s.id, source_event_id: "open", entry_date: s.date, currency: s.currency, memo,
    lines: compact([line("cash_drawer", "debit", s.delta_minor, { memo }), line("bank", "credit", s.delta_minor, { memo })]),
  };
}

/** Closing count: over is a gain, short is a loss, both on cash over and short. */
export function posVarianceEntry(s: { id: string; register: string | null; date: string; currency: string; variance_minor: number }): RuleEntry | null {
  if (!s.variance_minor) return null;
  const memo = `Cash ${s.variance_minor < 0 ? "short" : "over"}${s.register ? `: ${s.register}` : ""}`;
  return {
    source_kind: "pos_session", source_id: s.id, source_event_id: "close", entry_date: s.date, currency: s.currency, memo,
    lines: compact([line("cash_drawer", "debit", s.variance_minor, { memo }), line("cash_over_short", "credit", s.variance_minor, { memo })]),
  };
}

/* ─── donations, depreciation ──────────────────────────────────────────── */

export interface DonationForPosting {
  id: string;
  date: string;
  currency: string;
  method: string;
  total_minor: number;
  contact_id?: string | null;
}

/** The whole charge is income; the processor's real fee comes in from the bank line (the stored fee is an estimate). */
export function donationEntry(d: DonationForPosting): RuleEntry | null {
  if (d.total_minor <= 0) return null;
  const memo = `Donation (${d.method.replace(/_/g, " ")})`;
  const cash: AccountKey = d.method === "card" || d.method === "simulated" ? "clearing" : "bank";
  return {
    source_kind: "donation", source_id: d.id, source_event_id: "", entry_date: d.date, currency: d.currency, memo,
    lines: compact([line(cash, "debit", d.total_minor, { memo }), line("revenue", "credit", d.total_minor, { memo, contact_id: d.contact_id ?? null })]),
  };
}

export function donationRefundEntry(d: DonationForPosting): RuleEntry | null {
  const e = donationEntry(d);
  if (!e) return null;
  return { ...e, source_kind: "donation_refund", memo: `${e.memo} refunded`, lines: reverseLines(e.lines) };
}

/** One entry per deposit movement. `applied` and `returned` post with the invoice payment, so they have no entry here. */
export function depositEntry(m: { id: string; kind: string; label: string; date: string; currency: string; amount_minor: number; provider: string | null; contact_id?: string | null }): RuleEntry | null {
  if (m.amount_minor <= 0 || !["received", "refunded", "forfeited"].includes(m.kind)) return null;
  const memo = `Deposit ${m.kind === "forfeited" ? "kept" : m.kind}: ${m.label}`.slice(0, 300);
  const other: AccountKey = m.kind === "forfeited" ? "other_income" : cashAccountFor(m.provider);
  const deposits = line("customer_deposits", m.kind === "received" ? "credit" : "debit", m.amount_minor, { memo, contact_id: m.contact_id ?? null });
  const against = line(other, m.kind === "received" ? "debit" : "credit", m.amount_minor, { memo });
  return { source_kind: "deposit", source_id: m.id, source_event_id: m.kind, entry_date: m.date, currency: m.currency, memo, lines: compact([against, deposits]) };
}

export function depreciationEntry(d: { id: string; asset: string; period_key: string; date: string; currency: string; amount_minor: number }): RuleEntry | null {
  if (d.amount_minor <= 0) return null;
  const memo = `Depreciation ${d.period_key}: ${d.asset}`.slice(0, 300);
  return {
    source_kind: "depreciation", source_id: d.id, source_event_id: "", entry_date: d.date, currency: d.currency, memo,
    lines: compact([line("exp_depreciation", "debit", d.amount_minor, { memo }), line("accumulated_depreciation", "credit", d.amount_minor, { memo })]),
  };
}

/* ─── property: deposits handed back, owner statements, payouts ─────────── */

/** A refund by bank or cash leaves the bank; one through the payment provider already credited clearing and debited the receivable. Deductions post as invoice payments. */
export function propertyDepositEntry(d: { id: string; date: string; currency: string; amount_minor: number; method: string; contact_id?: string | null }): RuleEntry | null {
  if (d.amount_minor <= 0) return null;
  const memo = "Deposit refunded";
  return {
    source_kind: "property_deposit", source_id: d.id, source_event_id: "", entry_date: d.date, currency: d.currency, memo,
    lines: compact([line("deposits_held", "debit", d.amount_minor, { memo, contact_id: d.contact_id ?? null }), line(d.method === "provider" ? "ar" : "bank", "credit", d.amount_minor, { memo, contact_id: d.contact_id ?? null })]),
  };
}

/** What a month earned for the owner leaves income and is owed to them (a negative month the other way round). */
export function ownerStatementEntry(s: { id: string; date: string; currency: string; net_minor: number; label: string }): RuleEntry | null {
  if (s.net_minor === 0) return null;
  const memo = `Owner statement ${s.label}`.slice(0, 300);
  return { source_kind: "owner_statement", source_id: s.id, source_event_id: "", entry_date: s.date, currency: s.currency, memo, lines: compact([line("owner_distributions", "debit", s.net_minor, { memo }), line("owner_payable", "credit", s.net_minor, { memo })]) };
}

export function ownerPayoutEntry(p: { id: string; date: string; currency: string; amount_minor: number; label: string }): RuleEntry | null {
  if (p.amount_minor <= 0) return null;
  const memo = `Paid to owner: ${p.label}`.slice(0, 300);
  return { source_kind: "owner_payout", source_id: p.id, source_event_id: "", entry_date: p.date, currency: p.currency, memo, lines: compact([line("owner_payable", "debit", p.amount_minor, { memo }), line("bank", "credit", p.amount_minor, { memo })]) };
}

/* ─── generic helpers used by the journal ──────────────────────────────── */

/** Mirror image of a set of lines (reversal entries). */
export function reverseLines<T extends { debit: number; credit: number; base_debit?: number; base_credit?: number }>(lines: readonly T[]): T[] {
  return lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit, base_debit: l.base_credit, base_credit: l.base_debit }));
}

/**
 * Base-currency amounts for each line at `rate` (explicit base amounts win).
 * `residual` is base debits − base credits after rounding; the journal posts
 * it to the rounding account on a base-only line so the base books balance too.
 */
export function computeBase<T extends { debit: number; credit: number; base_debit?: number; base_credit?: number }>(
  lines: readonly T[],
  rate: number
): { lines: Array<T & { base_debit: number; base_credit: number }>; residual: number } {
  const out = lines.map((l) => ({
    ...l,
    base_debit: l.base_debit ?? round(l.debit * rate),
    base_credit: l.base_credit ?? round(l.credit * rate),
  }));
  const residual = out.reduce((a, l) => a + l.base_debit - l.base_credit, 0);
  return { lines: out, residual };
}

/** Split a bank amount into net + tax for a tax-inclusive categorisation. */
export function splitInclusive(grossMinor: number, rateBp: number): { net: number; tax: number } {
  const gross = Math.abs(grossMinor);
  if (!rateBp || rateBp <= 0) return { net: gross, tax: 0 };
  const net = round((gross * 10_000) / (10_000 + rateBp));
  return { net, tax: gross - net };
}

/* ─── sales commissions ────────────────────────────────────────────────── */

/** An approved commission statement: the cost is owed to the salesperson. */
export function commissionEntry(c: { id: string; period: string; date: string; currency: string; amount_minor: number }): RuleEntry | null {
  if (c.amount_minor <= 0) return null;
  const memo = `Sales commission ${c.period}`;
  return { source_kind: "commission", source_id: c.id, source_event_id: "", entry_date: c.date, currency: c.currency, memo, lines: compact([line("payroll_expense", "debit", c.amount_minor, { memo }), line("payroll_payable", "credit", c.amount_minor, { memo })]) };
}

export function commissionPaymentEntry(c: { id: string; period: string; date: string; currency: string; amount_minor: number; fx?: FxRates | null }): RuleEntry | null {
  if (c.amount_minor <= 0) return null;
  const memo = `Sales commission paid ${c.period}`;
  return { source_kind: "commission_payment", source_id: c.id, source_event_id: "", entry_date: c.date, currency: c.currency, memo, lines: settlementLines({ cash: "bank", party: "payroll_payable", amount: c.amount_minor, direction: "pay", fx: c.fx, memo }) };
}
