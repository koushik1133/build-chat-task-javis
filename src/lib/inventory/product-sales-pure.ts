import type { LineItem } from "@/lib/money/items";

/**
 * Arithmetic of the product sales report. No database here: `product-sales.ts` reads the documents and hands them in.
 *
 * Every document says what it charged without tax (`subtotal`). Its lines are scaled to that figure, so prices with tax
 * included, rounding and tax rates that changed since all give what was really charged.
 */

export const MAX_RANGE_DAYS = 366;
export const DEFAULT_RANGE_DAYS = 30;

/** One line of a sale, without tax and after every discount. */
export interface SoldLine {
  product_id: string | null;
  name: string;
  units: number;
  net_minor: number;
  /** What left the shelf for this line, when the till recorded it (kits). */
  kit?: Array<{ product_id: string; qty: number }>;
}

/** A document reduced to its lines. `returned` marks a credit note. `loose_minor` is refunded money that names no product. */
export interface SaleDoc {
  currency: string;
  lines: SoldLine[];
  returned?: boolean;
  loose_minor?: number;
}

export interface ReportProduct {
  id: string;
  parent_id: string | null;
  name: string;
  sku: string | null;
  kind: string;
  currency: string;
  cost_minor: number | null;
  track_stock: boolean;
  on_hand: number;
  reserved: number;
  is_gift_card: boolean;
  is_kit: boolean;
  has_options: boolean;
  active: boolean;
  deleted: boolean;
  created_at: string;
}

export interface ProductSalesRow {
  product_id: string | null;
  name: string;
  sku: string | null;
  kind: string | null;
  currency: string;
  units: number;
  net_minor: number;
  /** Null when a product sold here has no cost, or its cost is in another currency. */
  profit_minor: number | null;
  units_per_day: number;
  /** Null when stock is not tracked. */
  available: number | null;
  days_left: number | null;
}

export interface NotMovingRow {
  product_id: string;
  name: string;
  sku: string | null;
  on_hand: number;
  currency: string;
  tied_up_minor: number | null;
}

export interface CurrencyTotals {
  currency: string;
  net_minor: number;
  /** Profit on the products that have a cost. Null when none has. */
  profit_minor: number | null;
  /** Some products sold have no cost, so the profit covers only part of the sales. */
  profit_partial: boolean;
  /** Sold on lines that name no product. */
  other_minor: number;
  /** Given back without saying for which product. Not taken off any row. */
  refunds_minor: number;
}

export interface ProductSalesReport {
  from: string;
  to: string;
  days: number;
  timezone: string;
  /** More documents than the report reads: the figures cover only part of the dates. */
  truncated: boolean;
  totals: CurrencyTotals[];
  rows: ProductSalesRow[];
  not_moving: NotMovingRow[];
  tied_up: Array<{ currency: string; amount_minor: number }>;
}

const entered = (l: LineItem): number => Math.floor(l.qty * l.unit_minor + 0.5);
/** Lines that are money for something other than goods: a discount is not shared onto them. */
const isExtra = (l: LineItem): boolean => Boolean(l.ledger) || (!l.product_id && /^(shipping|tip)$/i.test(l.description.trim()));

/**
 * Lines of an order, invoice or credit note, without tax. `subtotal` is what the document charged before tax and `tax`
 * its tax. Discount lines are shared over the goods in proportion to their amounts; tips, deposits and levies are left out.
 */
export function documentLines(items: readonly LineItem[], subtotal: number, tax: number): SoldLine[] {
  const sum = items.reduce((n, l) => n + entered(l), 0);
  const inclusive = tax > 0 && Math.abs(sum - (subtotal + tax)) < Math.abs(sum - subtotal);
  const raw = items.map((l) => (inclusive ? entered(l) / (1 + (l.tax_rate_bp ?? 0) / 10_000) : entered(l)));
  const rawSum = raw.reduce((n, x) => n + x, 0);
  const scale = rawSum > 0 && subtotal >= 0 ? subtotal / rawSum : 1;

  const isDiscount = (l: LineItem) => l.unit_minor < 0 && !l.product_id && !l.ledger;
  const discount = items.reduce((n, l, i) => (isDiscount(l) ? n + raw[i] : n), 0);
  const base = items.reduce((n, l, i) => (raw[i] > 0 && !isExtra(l) ? n + raw[i] : n), 0);

  const out: SoldLine[] = [];
  items.forEach((l, i) => {
    if (isDiscount(l) || l.ledger || (!l.product_id && /^tip$/i.test(l.description.trim()))) return;
    const share = base > 0 && raw[i] > 0 && !isExtra(l) ? (discount * raw[i]) / base : 0;
    out.push({ product_id: l.product_id ?? null, name: l.description, units: l.unit_minor < 0 ? 0 : l.qty, net_minor: (raw[i] + share) * scale });
  });
  return out;
}

/** The parts of a till line this report uses (`pos_sales.items`). */
export interface TillLine {
  product_id: string | null;
  name: string;
  qty: number;
  net_minor: number;
  refunded_qty: number;
  gift_card?: boolean;
  kit?: Array<{ product_id: string; qty: number }>;
}

/** Till lines carry their own share of every discount and how many units came back. */
export function tillLines(items: readonly TillLine[]): SoldLine[] {
  const out: SoldLine[] = [];
  for (const l of items) {
    if (l.gift_card || !(l.qty > 0)) continue;
    const kept = Math.min(1, Math.max(0, (l.qty - l.refunded_qty) / l.qty));
    if (kept === 0) continue;
    out.push({
      product_id: l.product_id,
      name: l.name,
      units: l.qty * kept,
      net_minor: l.net_minor * kept,
      ...(l.kit?.length ? { kit: l.kit.map((k) => ({ product_id: k.product_id, qty: k.qty * kept })) } : {}),
    });
  }
  return out;
}

/** A credit note takes products off only when it names them. Otherwise its amount is shown on its own. */
export function creditDoc(items: readonly LineItem[], subtotal: number, tax: number, currency: string): SaleDoc {
  if (!items.some((l) => l.product_id)) return { currency, lines: [], returned: true, loose_minor: subtotal };
  return { currency, lines: documentLines(items, subtotal, tax), returned: true };
}

export interface Tally {
  sold: Map<string, { product_id: string; currency: string; name: string; units: number; net_minor: number }>;
  other: Map<string, number>;
  refunds: Map<string, number>;
  /** Units by product as sold, for lines whose parts the till did not record. Kits still have to be opened up. */
  unopened: Map<string, number>;
  /** Units the till recorded as parts of kits. */
  parts: Map<string, number>;
}

const add = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) ?? 0) + n);

export function newTally(): Tally {
  return { sold: new Map(), other: new Map(), refunds: new Map(), unopened: new Map(), parts: new Map() };
}

/** Add one document to the running totals, so only totals stay in memory. */
export function tallyDoc(t: Tally, doc: SaleDoc): void {
  const sign = doc.returned ? -1 : 1;
  const currency = doc.currency.toUpperCase();
  if (doc.loose_minor) add(t.refunds, currency, doc.loose_minor);
  for (const l of doc.lines) {
    if (!l.product_id) {
      add(t.other, currency, sign * l.net_minor);
      continue;
    }
    const key = `${l.product_id}|${currency}`;
    const row = t.sold.get(key) ?? { product_id: l.product_id, currency, name: l.name, units: 0, net_minor: 0 };
    row.units += sign * l.units;
    row.net_minor += sign * l.net_minor;
    t.sold.set(key, row);
    if (l.kit?.length) for (const k of l.kit) add(t.parts, k.product_id, sign * k.qty);
    else add(t.unopened, l.product_id, sign * l.units);
  }
}

/** Whole days of stock left at this pace. Null when nothing sold; 0 when the shelf is empty. */
export function daysLeft(available: number, perDay: number): number | null {
  if (perDay <= 0) return null;
  return available <= 0 ? 0 : Math.floor(available / perDay + 1e-9);
}

/** For stock that is not yet gone: "about 12 days left". */
export function daysLeftText(days: number): string {
  if (days > 365) return "over a year left";
  return days <= 0 ? "less than a day left" : `about ${days} ${days === 1 ? "day" : "days"} left`;
}

/** Days a product was on sale inside the range, at least one: something added last week is not judged on a month. */
export function paceDays(days: number, createdAt: string, end: Date): number {
  const age = Math.ceil((end.getTime() - new Date(createdAt).getTime()) / 86_400_000);
  return Math.max(1, Math.min(days, Number.isFinite(age) ? age : days));
}

const round2 = (n: number) => Math.round(n * 100) / 100;
/** Holds stock that can sit on a shelf: not a service, rental, gift card or kit (a kit's parts hold its stock). */
const isStocked = (p: ReportProduct): boolean => p.kind === "product" && p.track_stock && !p.is_gift_card && !p.is_kit && !p.has_options && !p.deleted;

export interface BuildInput {
  from: string;
  to: string;
  days: number;
  timezone: string;
  truncated: boolean;
  /** Start and end of the range as instants; the end is no later than now. */
  start: Date;
  end: Date;
  tally: Tally;
  /** Units that left stock by product, kits opened into their parts. */
  moved: ReadonlyMap<string, number>;
  products: readonly ReportProduct[];
  /** Cost of a kit from its parts, for kits without a cost of their own. */
  kitCosts?: ReadonlyMap<string, { cost_minor: number; currency: string }>;
}

export function buildReport(i: BuildInput): ProductSalesReport {
  const byId = new Map(i.products.map((p) => [p.id, p]));
  const rootOf = (p: ReportProduct): ReportProduct => (p.parent_id ? byId.get(p.parent_id) ?? p : p);
  const elapsed = Math.max(1, Math.min(i.days, Math.ceil((i.end.getTime() - i.start.getTime()) / 86_400_000)));

  // Stock and movement of each product as shown: options are added up under their product.
  const shelf = new Map<string, { available: number; on_hand: number; moved: number; tied: number | null; tracked: boolean }>();
  for (const p of i.products) {
    if (!isStocked(p)) continue;
    const root = rootOf(p);
    const s = shelf.get(root.id) ?? { available: 0, on_hand: 0, moved: 0, tied: 0, tracked: true };
    s.available += p.on_hand - p.reserved;
    s.on_hand += p.on_hand;
    s.moved += i.moved.get(p.id) ?? 0;
    if (p.on_hand > 0) s.tied = s.tied === null || !p.cost_minor || p.currency !== root.currency ? null : s.tied + p.on_hand * p.cost_minor;
    shelf.set(root.id, s);
  }

  const costOf = (p: ReportProduct | undefined, currency: string): number | null => {
    if (!p) return null;
    if (p.cost_minor) return p.currency === currency ? p.cost_minor : null;
    const kit = p.is_kit ? i.kitCosts?.get(p.id) : undefined;
    return kit && kit.currency === currency ? kit.cost_minor : null;
  };

  const rows = new Map<string, ProductSalesRow & { cost: number | null }>();
  const totals = new Map<string, CurrencyTotals>();
  const total = (currency: string): CurrencyTotals => {
    const t = totals.get(currency) ?? { currency, net_minor: 0, profit_minor: null, profit_partial: false, other_minor: 0, refunds_minor: 0 };
    totals.set(currency, t);
    return t;
  };

  for (const s of i.tally.sold.values()) {
    const p = byId.get(s.product_id);
    // A gift card is counted when it is spent, not when it is bought.
    if (p?.is_gift_card || Math.abs(s.units) < 1e-6 && Math.abs(s.net_minor) < 0.5) continue;
    const root = p ? rootOf(p) : null;
    const key = `${root?.id ?? s.product_id}|${s.currency}`;
    const row = rows.get(key) ?? {
      product_id: root && !root.deleted ? root.id : null, name: root ? `${root.name}${root.deleted ? " (deleted)" : ""}` : s.name, sku: root?.sku ?? null, kind: root?.kind ?? null, currency: s.currency,
      units: 0, net_minor: 0, profit_minor: null, units_per_day: 0, available: null, days_left: null, cost: 0,
    };
    row.units += s.units;
    row.net_minor += s.net_minor;
    const unit = costOf(p, s.currency);
    row.cost = row.cost === null || unit === null ? null : row.cost + unit * s.units;
    rows.set(key, row);
    const t = total(s.currency);
    t.net_minor += s.net_minor;
    if (unit === null) t.profit_partial = true;
    else t.profit_minor = (t.profit_minor ?? 0) + s.net_minor - unit * s.units;
  }
  for (const [c, n] of i.tally.other) total(c).other_minor += n;
  for (const [c, n] of i.tally.refunds) total(c).refunds_minor += n;

  const out = [...rows.values()].map(({ cost, ...r }): ProductSalesRow => {
    const root = r.product_id ? byId.get(r.product_id) : undefined;
    const stock = root ? shelf.get(root.id) : undefined;
    const span = root ? paceDays(elapsed, root.created_at, i.end) : elapsed;
    return {
      ...r,
      units: round2(r.units),
      net_minor: Math.round(r.net_minor),
      profit_minor: cost === null ? null : Math.round(r.net_minor - cost),
      units_per_day: round2(r.units / span),
      available: stock ? round2(stock.available) : null,
      // The pace of the shelf, so units sold inside kits count too.
      days_left: stock ? daysLeft(stock.available, stock.moved / span) : null,
    };
  });
  out.sort((a, b) => b.net_minor - a.net_minor || a.name.localeCompare(b.name));

  const notMoving: NotMovingRow[] = [];
  for (const [id, s] of shelf) {
    const p = byId.get(id)!;
    // Added during these dates: too new to call it slow.
    if (s.on_hand <= 0 || s.moved > 1e-6 || !p.active || p.deleted || new Date(p.created_at) >= i.start) continue;
    notMoving.push({ product_id: id, name: p.name, sku: p.sku, on_hand: round2(s.on_hand), currency: p.currency, tied_up_minor: s.tied === null ? null : Math.round(s.tied) });
  }
  notMoving.sort((a, b) => (b.tied_up_minor ?? -1) - (a.tied_up_minor ?? -1) || a.name.localeCompare(b.name));
  const tied = new Map<string, number>();
  for (const r of notMoving) if (r.tied_up_minor) add(tied, r.currency, r.tied_up_minor);

  return {
    from: i.from, to: i.to, days: i.days, timezone: i.timezone, truncated: i.truncated,
    totals: [...totals.values()]
      .map((t) => ({ ...t, net_minor: Math.round(t.net_minor), profit_minor: t.profit_minor === null ? null : Math.round(t.profit_minor), other_minor: Math.round(t.other_minor), refunds_minor: Math.round(t.refunds_minor) }))
      .sort((a, b) => b.net_minor - a.net_minor),
    rows: out,
    not_moving: notMoving,
    tied_up: [...tied].map(([currency, amount_minor]) => ({ currency, amount_minor })),
  };
}

/** Days of stock left for each stocked product or choice (not added up), for the reorder list. */
export function stockDaysLeft(products: readonly ReportProduct[], moved: ReadonlyMap<string, number>, days: number, end: Date): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of products) {
    if (!isStocked(p)) continue;
    const left = daysLeft(p.on_hand - p.reserved, (moved.get(p.id) ?? 0) / paceDays(days, p.created_at, end));
    if (left !== null) out[p.id] = left;
  }
  return out;
}

/* ── dates ───────────────────────────────────────────────────────────────── */

const dayNumber = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
export const addDays = (d: string, n: number): string => new Date((dayNumber(d) + n) * 86_400_000).toISOString().slice(0, 10);

export type RangeResult = { ok: true; from: string; to: string; days: number } | { ok: false; detail: string };

/** Both days included. Dates must already be real calendar dates. */
export function resolveRange(from: string | null, to: string | null, today: string): RangeResult {
  const end = to ?? (from && dayNumber(from) + DEFAULT_RANGE_DAYS - 1 < dayNumber(today) ? addDays(from, DEFAULT_RANGE_DAYS - 1) : today);
  const start = from ?? addDays(end, -(DEFAULT_RANGE_DAYS - 1));
  const days = dayNumber(end) - dayNumber(start) + 1;
  if (days < 1) return { ok: false, detail: "The first date must be on or before the last date." };
  if (days > MAX_RANGE_DAYS) return { ok: false, detail: `Choose at most ${MAX_RANGE_DAYS} days.` };
  return { ok: true, from: start, to: end, days };
}
