import { computeTotals as computeTaxTotals, roundHalfUp, type TaxBreakdownRow, type TaxRateLike, type RoundingMode } from "@/lib/money/tax";

/**
 * Point-of-sale cart engine (pure, client-safe: no DB, no clock).
 *
 * Order of operations, all in minor units:
 *   1. line amount   = qty × (override price or catalogue price)
 *   2. line discount (percent or amount, capped at the line amount)
 *   3. cart discount on what is left, spread across lines pro rata
 *   4. extra discounts (vouchers, loyalty points) on what is left, same spread
 *   5. tax through the shared tax engine (inclusive or exclusive prices)
 *   6. tip (never taxed, never discounted)
 *   7. cash rounding on the part of the total that is paid in cash
 *
 * Every discount is applied before tax, so tax always follows the money the
 * customer actually pays for the goods.
 */

export type DiscountSpec = { type: "percent"; value: number } | { type: "amount"; value: number };

export interface CartLine {
  product_id?: string | null;
  name: string;
  qty: number;
  /** Catalogue unit price. */
  unit_minor: number;
  /** Manager-approved price for this sale; replaces `unit_minor`. */
  override_minor?: number | null;
  discount?: DiscountSpec | null;
  tax_rate_bp?: number | null;
  tax_rate_id?: string | null;
  tax_rate_ids?: string[] | null;
  note?: string | null;
}

export interface ExtraDiscount {
  label: string;
  amount_minor: number;
}

export interface CartInput {
  lines: readonly CartLine[];
  cart_discount?: DiscountSpec | null;
  extra_discounts?: readonly ExtraDiscount[];
  tip_minor?: number | null;
}

export interface CartOptions {
  /** Prices already contain tax. */
  inclusive?: boolean;
  rounding?: RoundingMode;
  rates?: readonly TaxRateLike[];
}

export interface PricedLine {
  product_id: string | null;
  name: string;
  qty: number;
  /** Price charged per unit before discounts (override when present). */
  unit_minor: number;
  list_unit_minor: number;
  overridden: boolean;
  /** qty × unit, as priced (contains tax when prices are inclusive). */
  gross_minor: number;
  line_discount_minor: number;
  cart_discount_minor: number;
  extra_discount_minor: number;
  /** Tax-exclusive amount after every discount. */
  net_minor: number;
  tax_minor: number;
  /** What the customer pays for this line (net + tax). */
  total_minor: number;
  tax_rate_bp: number;
  tax_rate_id: string | null;
  tax_rate_ids: string[] | null;
  note: string | null;
}

export interface CartTotals {
  lines: PricedLine[];
  /** Sum of line amounts before any discount. */
  subtotal_minor: number;
  /** Every discount (line + cart + extra). */
  discount_minor: number;
  /** Line + cart discounts only (what a cashier typed in). */
  manual_discount_minor: number;
  extra_discount_minor: number;
  /** Tax-exclusive goods amount after discounts. */
  net_minor: number;
  tax_minor: number;
  tip_minor: number;
  /** Goods + tax + tip, before cash rounding. */
  total_minor: number;
  breakdown: TaxBreakdownRow[];
  inclusive: boolean;
}

const int = (n: unknown): number => {
  const v = Math.trunc(Number(n));
  return Number.isFinite(v) ? v : 0;
};

/** Discount amount for a base, never negative and never more than the base. */
export function discountAmount(base: number, spec: DiscountSpec | null | undefined): number {
  if (!spec || base <= 0) return 0;
  const value = Number(spec.value);
  if (!Number.isFinite(value) || value <= 0) return 0;
  const raw = spec.type === "percent" ? roundHalfUp((base * Math.min(value, 100)) / 100) : Math.trunc(value);
  return Math.min(Math.max(raw, 0), base);
}

/** Split `amount` across `weights` so the parts sum exactly to it (largest remainder, stable). */
export function allocateProRata(amount: number, weights: readonly number[]): number[] {
  const total = weights.reduce((s, w) => s + Math.max(0, w), 0);
  const want = Math.min(Math.max(0, int(amount)), total);
  if (want <= 0 || total <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (Math.max(0, w) * want) / total);
  const parts = exact.map((e) => Math.floor(e));
  let left = want - parts.reduce((s, p) => s + p, 0);
  const order = exact.map((e, i) => ({ i, frac: e - Math.floor(e) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const o of order) {
    if (left <= 0) break;
    if (parts[o.i] < Math.max(0, weights[o.i])) {
      parts[o.i] += 1;
      left -= 1;
    }
  }
  return parts;
}

export function priceCart(cart: CartInput, opts: CartOptions = {}): CartTotals {
  const inclusive = opts.inclusive === true;
  const rates = opts.rates ?? [];
  const base = cart.lines.map((l) => {
    const qty = Math.max(0, Number(l.qty) || 0);
    const overridden = l.override_minor !== null && l.override_minor !== undefined && int(l.override_minor) !== int(l.unit_minor);
    const unit = Math.max(0, overridden ? int(l.override_minor) : int(l.unit_minor));
    const gross = roundHalfUp(qty * unit);
    const lineDiscount = discountAmount(gross, l.discount);
    return { line: l, qty, unit, overridden, gross, lineDiscount, remaining: gross - lineDiscount };
  });

  const afterLine = base.reduce((s, b) => s + b.remaining, 0);
  const cartDiscountTotal = discountAmount(afterLine, cart.cart_discount);
  const cartParts = allocateProRata(cartDiscountTotal, base.map((b) => b.remaining));
  base.forEach((b, i) => (b.remaining -= cartParts[i]));

  const extraParts = base.map(() => 0);
  for (const d of cart.extra_discounts ?? []) {
    const left = base.reduce((s, b) => s + b.remaining, 0);
    const parts = allocateProRata(Math.min(Math.max(0, int(d.amount_minor)), left), base.map((b) => b.remaining));
    base.forEach((b, i) => {
      b.remaining -= parts[i];
      extraParts[i] += parts[i];
    });
  }

  const taxable = base.map((b) => ({ qty: 1, unit_minor: b.remaining, tax_rate_bp: b.line.tax_rate_bp ?? 0, tax_rate_id: b.line.tax_rate_id ?? null, tax_rate_ids: b.line.tax_rate_ids ?? null }));
  const rounding = opts.rounding ?? "per_line";
  const all = computeTaxTotals(taxable, rates, { inclusive, rounding });
  // Per-line figures always use per-line rounding so refunds by line are exact; any per-total difference lands on the document tax.
  const lines: PricedLine[] = base.map((b, i) => {
    const one = computeTaxTotals([taxable[i]], rates, { inclusive, rounding: "per_line" });
    return {
      product_id: b.line.product_id ?? null,
      name: b.line.name,
      qty: b.qty,
      unit_minor: b.unit,
      list_unit_minor: Math.max(0, int(b.line.unit_minor)),
      overridden: b.overridden,
      gross_minor: b.gross,
      line_discount_minor: b.lineDiscount,
      cart_discount_minor: cartParts[i],
      extra_discount_minor: extraParts[i],
      net_minor: one.subtotal_minor,
      tax_minor: one.tax_minor,
      total_minor: one.total_minor,
      tax_rate_bp: int(b.line.tax_rate_bp ?? 0),
      tax_rate_id: b.line.tax_rate_id ?? null,
      tax_rate_ids: b.line.tax_rate_ids ?? null,
      note: b.line.note?.trim() || null,
    };
  });

  const subtotal = base.reduce((s, b) => s + b.gross, 0);
  const manual = base.reduce((s, b) => s + b.lineDiscount, 0) + cartDiscountTotal;
  const extra = extraParts.reduce((s, p) => s + p, 0);
  const tip = Math.max(0, int(cart.tip_minor ?? 0));
  return {
    lines,
    subtotal_minor: subtotal,
    discount_minor: manual + extra,
    manual_discount_minor: manual,
    extra_discount_minor: extra,
    net_minor: all.subtotal_minor,
    tax_minor: all.tax_minor,
    tip_minor: tip,
    total_minor: all.total_minor + tip,
    breakdown: all.breakdown,
    inclusive,
  };
}

/* ── cash rounding ───────────────────────────────────────────────────────── */

export interface RoundingRule {
  /** Smallest cash unit in minor units (5 = nearest 0.05). 0 or 1 = no rounding. */
  increment: number;
  mode: "nearest" | "up" | "down";
}

export const NO_ROUNDING: RoundingRule = { increment: 1, mode: "nearest" };

export function roundCash(amountMinor: number, rule: RoundingRule | null | undefined): number {
  const inc = int(rule?.increment ?? 1);
  const amount = int(amountMinor);
  if (inc <= 1 || amount <= 0) return Math.max(0, amount);
  const rem = amount % inc;
  if (rem === 0) return amount;
  const down = amount - rem;
  if (rule?.mode === "down") return down;
  if (rule?.mode === "up") return down + inc;
  return rem * 2 >= inc ? down + inc : down;
}

/* ── tenders ─────────────────────────────────────────────────────────────── */

export const TENDER_METHODS = ["cash", "card", "gift_card", "store_credit", "external"] as const;
export type TenderMethod = (typeof TENDER_METHODS)[number];
/** Every value the `pos_payments.method` column may hold. */
export const PAYMENT_METHODS = ["cash", "card", "gift_card", "store_credit", "voucher", "loyalty", "external", "split"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export interface TenderInput {
  method: TenderMethod;
  /** Amount applied to the sale. For cash this is the amount handed over. */
  amount_minor: number;
  /** Gift card / store credit code. */
  code?: string | null;
  /** External terminal reference (approval code, slip number). */
  reference?: string | null;
}

export interface SettledPayment {
  method: TenderMethod;
  amount_minor: number;
  tendered_minor: number;
  change_minor: number;
  code: string | null;
  reference: string | null;
}

export type SettleResult =
  | { ok: true; rounding_minor: number; total_minor: number; change_minor: number; payments: SettledPayment[] }
  | { ok: false; code: "no_tender" | "invalid_amount" | "over_tender" | "underpaid" | "cash_not_needed"; message: string; remaining_minor: number };

/**
 * Validate a (split) tender against a sale total and work out cash rounding
 * and change. Non-cash tenders must not exceed the total (no change is given
 * on a card); cash covers whatever is left, rounded to the cash increment.
 */
export function settleTenders(totalMinor: number, tenders: readonly TenderInput[], rule: RoundingRule | null = null): SettleResult {
  const total = Math.max(0, int(totalMinor));
  if (tenders.length === 0 && total > 0) return { ok: false, code: "no_tender", message: "Add a payment", remaining_minor: total };
  for (const t of tenders) {
    if (!Number.isInteger(t.amount_minor) || t.amount_minor <= 0) return { ok: false, code: "invalid_amount", message: "Payment amounts must be positive", remaining_minor: total };
  }
  const nonCash = tenders.filter((t) => t.method !== "cash");
  const cash = tenders.filter((t) => t.method === "cash");
  const nonCashTotal = nonCash.reduce((s, t) => s + t.amount_minor, 0);
  if (nonCashTotal > total) return { ok: false, code: "over_tender", message: "Card and voucher payments cannot exceed the total", remaining_minor: 0 };
  const cashDue = total - nonCashTotal;
  const cashTendered = cash.reduce((s, t) => s + t.amount_minor, 0);
  if (cashDue === 0 && cashTendered > 0) return { ok: false, code: "cash_not_needed", message: "The other payments already cover the total", remaining_minor: 0 };
  const roundedDue = cash.length > 0 ? roundCash(cashDue, rule) : cashDue;
  if (cashTendered < roundedDue) return { ok: false, code: "underpaid", message: "The payments do not cover the total", remaining_minor: roundedDue - cashTendered };
  const change = cashTendered - roundedDue;
  const payments: SettledPayment[] = nonCash.map((t) => ({ method: t.method, amount_minor: t.amount_minor, tendered_minor: t.amount_minor, change_minor: 0, code: t.code?.trim() || null, reference: t.reference?.trim() || null }));
  // Change comes out of the last cash tender; each cash row keeps what stayed in the drawer.
  let changeLeft = change;
  const cashRows: SettledPayment[] = [];
  for (let i = cash.length - 1; i >= 0; i--) {
    const give = Math.min(changeLeft, cash[i].amount_minor);
    changeLeft -= give;
    cashRows.unshift({ method: "cash", amount_minor: cash[i].amount_minor - give, tendered_minor: cash[i].amount_minor, change_minor: give, code: null, reference: null });
  }
  payments.push(...cashRows.filter((r) => r.tendered_minor > 0));
  const rounding = roundedDue - cashDue;
  return { ok: true, rounding_minor: rounding, total_minor: total + rounding, change_minor: change, payments };
}

/** Handy "exact / next note" suggestions for the cash keypad. */
export function quickCashAmounts(dueMinor: number, notes: readonly number[] = [500, 1000, 2000, 5000, 10000]): number[] {
  const due = Math.max(0, int(dueMinor));
  if (due === 0) return [];
  const out = new Set<number>([due]);
  for (const n of notes) {
    if (n <= 0) continue;
    const up = Math.ceil(due / n) * n;
    if (up > due) out.add(up);
  }
  return [...out].sort((a, b) => a - b).slice(0, 5);
}

/* ── drawer maths ────────────────────────────────────────────────────────── */

export interface DrawerInputs {
  opening_float_minor: number;
  cash_sales_minor: number;
  cash_refunds_minor: number;
  pay_ins_minor: number;
  pay_outs_minor: number;
  drops_minor: number;
}

/** float + cash sales − cash refunds + pay-ins − pay-outs − drops */
export function expectedCash(d: DrawerInputs): number {
  return int(d.opening_float_minor) + int(d.cash_sales_minor) - int(d.cash_refunds_minor) + int(d.pay_ins_minor) - int(d.pay_outs_minor) - int(d.drops_minor);
}

/** Counted − expected: positive = over, negative = short. */
export function cashVariance(countedMinor: number, expectedMinor: number): number {
  return int(countedMinor) - int(expectedMinor);
}

/** Sum a count-by-denomination sheet: { "2000": 3, "500": 1 } → 6500. */
export function countDenominations(counts: Readonly<Record<string, number>>): number {
  let total = 0;
  for (const [value, n] of Object.entries(counts)) {
    const v = int(value);
    const c = int(n);
    if (v > 0 && c > 0) total += v * c;
  }
  return total;
}

export const DEFAULT_DENOMINATIONS = [10000, 5000, 2000, 1000, 500, 200, 100, 50, 25, 10, 5, 1] as const;

/* ── register settings ───────────────────────────────────────────────────── */

export interface RegisterSettings {
  /** Product ids pinned to the quick-key grid, in order. */
  quick_keys: string[];
  /** Tip buttons, percent of the pre-tip total. */
  tip_presets: number[];
  rounding: RoundingRule;
  oversell: "allow" | "block";
  /** Manual discounts above this share of the subtotal need a manager (percent). */
  discount_approval_pct: number;
  /** Voids / refunds above this amount need a manager. 0 = always. */
  void_approval_minor: number;
  /** |variance| above this raises the cash-variance alert. */
  variance_alert_minor: number;
}

export const DEFAULT_REGISTER_SETTINGS: RegisterSettings = {
  quick_keys: [],
  tip_presets: [10, 15, 20],
  rounding: NO_ROUNDING,
  oversell: "block",
  discount_approval_pct: 20,
  void_approval_minor: 5000,
  variance_alert_minor: 500,
};

export function parseRegisterSettings(raw: string | Record<string, unknown> | null | undefined): RegisterSettings {
  let v: Record<string, unknown> = {};
  if (typeof raw === "string") {
    try {
      const p: unknown = JSON.parse(raw);
      if (p && typeof p === "object" && !Array.isArray(p)) v = p as Record<string, unknown>;
    } catch {
      v = {};
    }
  } else if (raw && typeof raw === "object") v = raw;
  const d = DEFAULT_REGISTER_SETTINGS;
  const r = (v.rounding && typeof v.rounding === "object" ? v.rounding : {}) as Record<string, unknown>;
  const inc = int(r.increment ?? 1);
  const clamp = (n: unknown, lo: number, hi: number, def: number): number => {
    const x = Number(n);
    return Number.isFinite(x) ? Math.min(Math.max(x, lo), hi) : def;
  };
  return {
    quick_keys: Array.isArray(v.quick_keys) ? v.quick_keys.filter((x): x is string => typeof x === "string" && x.length <= 100).slice(0, 60) : d.quick_keys,
    tip_presets: Array.isArray(v.tip_presets) ? v.tip_presets.map(Number).filter((n) => Number.isFinite(n) && n > 0 && n <= 100).slice(0, 4) : d.tip_presets,
    rounding: { increment: inc >= 1 && inc <= 10_000 ? inc : 1, mode: r.mode === "up" || r.mode === "down" ? r.mode : "nearest" },
    oversell: v.oversell === "allow" ? "allow" : "block",
    discount_approval_pct: clamp(v.discount_approval_pct, 0, 100, d.discount_approval_pct),
    void_approval_minor: Math.trunc(clamp(v.void_approval_minor, 0, 1_000_000_000_000, d.void_approval_minor)),
    variance_alert_minor: Math.trunc(clamp(v.variance_alert_minor, 0, 1_000_000_000_000, d.variance_alert_minor)),
  };
}

/* ── approvals ───────────────────────────────────────────────────────────── */

export type ApprovalReason = "price_override" | "discount_over_threshold";

/** Which manager approvals a cart needs before it can be completed. */
export function approvalsNeeded(totals: CartTotals, settings: Pick<RegisterSettings, "discount_approval_pct">): ApprovalReason[] {
  const out: ApprovalReason[] = [];
  if (totals.lines.some((l) => l.overridden)) out.push("price_override");
  if (totals.subtotal_minor > 0 && totals.manual_discount_minor > 0) {
    const pct = (totals.manual_discount_minor * 100) / totals.subtotal_minor;
    if (pct > settings.discount_approval_pct + 1e-9) out.push("discount_over_threshold");
  }
  return out;
}

/* ── refunds ─────────────────────────────────────────────────────────────── */

export interface RefundLineRequest {
  line: number;
  qty: number;
}

export interface RefundLineAmount {
  line: number;
  qty: number;
  amount_minor: number;
  tax_minor: number;
}

/**
 * Amount to give back for part of a sale. `refundedQty[i]` is what earlier
 * refunds already returned for line i; the last units of a line take the
 * remainder so several partial refunds add up to exactly the line total.
 */
export function refundAmounts(lines: readonly Pick<PricedLine, "qty" | "total_minor" | "tax_minor">[], requests: readonly RefundLineRequest[], refundedQty: readonly number[] = []): RefundLineAmount[] {
  const out: RefundLineAmount[] = [];
  // The same line listed twice is one request: each entry is checked against what is left, so duplicates would refund the line twice.
  const merged = new Map<number, number>();
  for (const r of requests) merged.set(r.line, (merged.get(r.line) ?? 0) + Number(r.qty));
  for (const r of [...merged].map(([line, qty]) => ({ line, qty }))) {
    const l = lines[r.line];
    if (!l) throw new Error(`Line ${r.line + 1} does not exist on this sale`);
    const already = Number(refundedQty[r.line] ?? 0);
    const qty = Number(r.qty);
    if (!(qty > 0)) throw new Error("Refund quantity must be positive");
    if (already + qty > l.qty + 1e-9) throw new Error(`Only ${Math.max(0, l.qty - already)} left to refund on line ${r.line + 1}`);
    const share = (q: number, whole: number): number => (l.qty > 0 ? Math.floor((whole * q) / l.qty) : 0);
    const final = already + qty >= l.qty - 1e-9;
    const amount = final ? l.total_minor - share(already, l.total_minor) : share(already + qty, l.total_minor) - share(already, l.total_minor);
    const tax = final ? l.tax_minor - share(already, l.tax_minor) : share(already + qty, l.tax_minor) - share(already, l.tax_minor);
    out.push({ line: r.line, qty, amount_minor: amount, tax_minor: tax });
  }
  return out;
}

export interface RefundablePayment {
  id: string;
  method: string;
  amount_minor: number;
  refunded_minor: number;
}

/** Spread a refund over the original tenders: non-cash first (in the order taken), cash last. */
export function allocateRefund(amountMinor: number, payments: readonly RefundablePayment[]): Array<{ payment_id: string; method: string; amount_minor: number }> {
  let left = Math.max(0, int(amountMinor));
  const out: Array<{ payment_id: string; method: string; amount_minor: number }> = [];
  const ordered = [...payments.filter((p) => p.method !== "cash"), ...payments.filter((p) => p.method === "cash")];
  for (const p of ordered) {
    if (left <= 0) break;
    const room = Math.max(0, int(p.amount_minor) - int(p.refunded_minor));
    const take = Math.min(room, left);
    if (take > 0) {
      out.push({ payment_id: p.id, method: p.method, amount_minor: take });
      left -= take;
    }
  }
  if (left > 0) throw new Error("Refund is more than was paid on this sale");
  return out;
}
