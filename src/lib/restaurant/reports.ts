import { query } from "@/lib/dsql";
import { loadActiveBomGraph } from "@/lib/manufacturing/boms";
import { ledgerHints } from "@/lib/manufacturing/ledger-hooks";
import { isBomCycle, rollUpCost, type BomLite } from "@/lib/manufacturing/pure";
import { tableExists } from "@/lib/table-exists";
import { getContext, parseList } from "./db";
import { foodCostPct, lineTotal, type ChosenModifier } from "./pure";

/** Hospitality reports. Sales that were voided at the till are left out; money is what the bills actually took. */

export interface Period {
  from: Date;
  to: Date;
}

export interface ServiceReport {
  currency: string;
  tabs: number;
  covers: number;
  /** Bills without tips. */
  sales_minor: number;
  tips_minor: number;
  average_per_cover_minor: number | null;
  average_turn_min: number | null;
  by_kind: Array<{ kind: string; tabs: number; covers: number; sales_minor: number }>;
  by_day: Array<{ day: string; tabs: number; covers: number; sales_minor: number }>;
  by_party: Array<{ party: string; tabs: number; average_turn_min: number | null }>;
  reservations: { booked: number; seated: number; cancelled: number; no_show: number; no_show_pct: number | null };
}

const NOT_VOIDED = `LEFT JOIN pos_sales s ON s.id = b.sale_id AND s.user_id = b.user_id`;

export async function serviceReport(dataId: string, p: Period): Promise<ServiceReport> {
  const { currency, timezone } = await getContext(dataId);
  const [tabs, bills, res] = await Promise.all([
    query<{ id: string; kind: string; covers: number; opened_at: string | Date; closed_at: string | Date | null; day: string }>(
      `SELECT id, kind, covers, opened_at, closed_at, to_char(closed_at AT TIME ZONE $4, 'YYYY-MM-DD') AS day FROM rest_tabs WHERE user_id = $1 AND status = 'closed' AND closed_at >= $2 AND closed_at < $3 ORDER BY closed_at ASC LIMIT 20000`,
      [dataId, p.from.toISOString(), p.to.toISOString(), timezone]
    ),
    query<{ tab_id: string; total_minor: string; tip_minor: string; refunded: string | null }>(
      `SELECT b.tab_id, b.total_minor, b.tip_minor, s.refunded_minor AS refunded FROM rest_bills b JOIN rest_tabs t ON t.id = b.tab_id AND t.user_id = b.user_id ${NOT_VOIDED} WHERE b.user_id = $1 AND b.status = 'paid' AND t.status = 'closed' AND t.closed_at >= $2 AND t.closed_at < $3 AND COALESCE(s.status, '') <> 'voided' LIMIT 40000`,
      [dataId, p.from.toISOString(), p.to.toISOString()]
    ),
    query<{ status: string; n: string }>(`SELECT status, COUNT(*) AS n FROM rest_reservations WHERE user_id = $1 AND starts_at >= $2 AND starts_at < $3 GROUP BY status`, [dataId, p.from.toISOString(), p.to.toISOString()]),
  ]);
  const sales = new Map<string, number>();
  let tips = 0;
  for (const b of bills) {
    const net = Number(b.total_minor) - Number(b.tip_minor) - Number(b.refunded ?? 0);
    sales.set(b.tab_id, (sales.get(b.tab_id) ?? 0) + net);
    tips += Number(b.tip_minor);
  }
  const kinds = new Map<string, ServiceReport["by_kind"][number]>();
  const days = new Map<string, ServiceReport["by_day"][number]>();
  const parties = new Map<string, number[]>();
  const turns: number[] = [];
  let covers = 0;
  let dineSales = 0;
  let total = 0;
  for (const t of tabs) {
    const amount = sales.get(t.id) ?? 0;
    const dine = t.kind === "dine_in";
    const c = dine ? Number(t.covers) : 0;
    total += amount;
    const k = kinds.get(t.kind) ?? { kind: t.kind, tabs: 0, covers: 0, sales_minor: 0 };
    kinds.set(t.kind, { ...k, tabs: k.tabs + 1, covers: k.covers + c, sales_minor: k.sales_minor + amount });
    const d = days.get(t.day) ?? { day: t.day, tabs: 0, covers: 0, sales_minor: 0 };
    days.set(t.day, { ...d, tabs: d.tabs + 1, covers: d.covers + c, sales_minor: d.sales_minor + amount });
    if (dine && t.closed_at) {
      covers += c;
      dineSales += amount;
      const min = (new Date(t.closed_at).getTime() - new Date(t.opened_at).getTime()) / 60_000;
      turns.push(min);
      const key = c <= 2 ? "1-2" : c <= 4 ? "3-4" : c <= 6 ? "5-6" : "7+";
      parties.set(key, [...(parties.get(key) ?? []), min]);
    }
  }
  const avg = (xs: readonly number[]): number | null => (xs.length > 0 ? Math.round(xs.reduce((s, x) => s + x, 0) / xs.length) : null);
  const count = (s: string): number => Number(res.find((r) => r.status === s)?.n ?? 0);
  const kept = count("seated") + count("completed");
  return {
    currency, tabs: tabs.length, covers, sales_minor: total, tips_minor: tips, average_per_cover_minor: covers > 0 ? Math.round(dineSales / covers) : null, average_turn_min: avg(turns),
    by_kind: [...kinds.values()], by_day: [...days.values()], by_party: ["1-2", "3-4", "5-6", "7+"].filter((k) => parties.has(k)).map((k) => ({ party: k, tabs: (parties.get(k) ?? []).length, average_turn_min: avg(parties.get(k) ?? []) })),
    reservations: { booked: res.reduce((s, r) => s + Number(r.n), 0), seated: kept, cancelled: count("cancelled"), no_show: count("no_show"), no_show_pct: kept + count("no_show") > 0 ? Math.round((count("no_show") / (kept + count("no_show"))) * 1000) / 10 : null },
  };
}

export interface ItemSalesRow {
  item_id: string | null;
  name: string;
  qty: number;
  /** At menu price, before bill discounts and tax handling. */
  sales_minor: number;
  recipe_unit_minor: number | null;
  recipe_cost_minor: number;
  food_cost_pct: number | null;
  has_recipe: boolean;
}

interface SoldRow { item_id: string | null; product_id: string | null; name: string; qty: number; unit_minor: string | number; modifiers: string }

async function soldRows(dataId: string, p: Period): Promise<SoldRow[]> {
  return query<SoldRow>(
    `SELECT i.item_id, i.product_id, i.name, i.qty, i.unit_minor, i.modifiers FROM rest_tab_items i JOIN rest_bills b ON b.id = i.bill_id AND b.user_id = i.user_id ${NOT_VOIDED}
      WHERE i.user_id = $1 AND i.status <> 'void' AND i.source <> 'fee' AND b.status = 'paid' AND b.paid_at >= $2 AND b.paid_at < $3 AND COALESCE(s.status, '') <> 'voided' LIMIT 100000`,
    [dataId, p.from.toISOString(), p.to.toISOString()]
  );
}

interface CostBook {
  unit: (productId: string) => { cost: number; recipe: boolean };
}

/** Cost of one unit of a product: its active recipe rolled up (labour and overhead left out of food cost), else its stock cost. */
async function costBook(dataId: string): Promise<CostBook> {
  const graph: Map<string, BomLite> = (await tableExists("boms")) ? await loadActiveBomGraph(dataId) : new Map();
  const rows = await query<{ id: string; cost_minor: string | number | null }>(`SELECT id, cost_minor FROM products WHERE user_id = $1 LIMIT 20000`, [dataId]);
  const costs = new Map(rows.map((r) => [r.id, Number(r.cost_minor ?? 0)]));
  // Food cost is ingredients only: the same recipes without their labour operations.
  const food = new Map([...graph].map(([k, v]) => [k, { ...v, operations: [] }]));
  const memo = new Map<string, { cost: number; recipe: boolean }>();
  return {
    unit: (id) => {
      const hit = memo.get(id);
      if (hit) return hit;
      let out = { cost: costs.get(id) ?? 0, recipe: false };
      if (food.has(id)) {
        try {
          out = { cost: rollUpCost(id, food, costs, { overheadPct: 0 }).unit_cost_minor, recipe: true };
        } catch (err) {
          if (!isBomCycle(err)) throw err;
        }
      }
      memo.set(id, out);
      return out;
    },
  };
}

export async function itemSales(dataId: string, p: Period, limit = 500): Promise<{ currency: string; rows: ItemSalesRow[]; total_qty: number; total_sales_minor: number; total_cost_minor: number; food_cost_pct: number | null }> {
  const [{ currency }, sold, costs] = await Promise.all([getContext(dataId), soldRows(dataId, p), costBook(dataId)]);
  const by = new Map<string, ItemSalesRow & { raw: number }>();
  for (const r of sold) {
    const modifiers = parseList<ChosenModifier>(r.modifiers);
    const key = r.item_id ?? r.name;
    const base = r.product_id ? costs.unit(r.product_id) : { cost: 0, recipe: false };
    const extra = modifiers.reduce((s, m) => s + (m.product_id ? costs.unit(m.product_id).cost : 0), 0);
    const qty = Number(r.qty);
    const cur = by.get(key) ?? { item_id: r.item_id, name: r.name, qty: 0, sales_minor: 0, recipe_unit_minor: r.product_id ? Math.round(base.cost) : null, recipe_cost_minor: 0, food_cost_pct: null, has_recipe: base.recipe, raw: 0 };
    cur.qty += qty;
    cur.sales_minor += lineTotal({ qty, unit_minor: Number(r.unit_minor), modifiers });
    cur.raw += qty * (base.cost + extra);
    by.set(key, cur);
  }
  const rows = [...by.values()].map(({ raw, ...r }): ItemSalesRow => ({ ...r, recipe_cost_minor: Math.round(raw), food_cost_pct: foodCostPct(Math.round(raw), r.sales_minor) })).sort((a, b) => b.sales_minor - a.sales_minor || a.name.localeCompare(b.name));
  const total = rows.reduce((s, r) => s + r.sales_minor, 0);
  const cost = rows.reduce((s, r) => s + r.recipe_cost_minor, 0);
  return { currency, rows: rows.slice(0, limit), total_qty: rows.reduce((s, r) => s + r.qty, 0), total_sales_minor: total, total_cost_minor: cost, food_cost_pct: foodCostPct(cost, total) };
}

export interface FoodCostRow {
  product_id: string;
  name: string;
  unit: string | null;
  /** What the recipes of the dishes sold call for. */
  recipe_qty: number;
  /** What left stock: till sales, waste and count corrections. */
  used_qty: number;
  variance_qty: number;
  variance_minor: number;
}

/**
 * Food cost against recipe: ingredients the sold dishes should have used, next
 * to what left stock in the same period (till consumption, rollbacks and stock
 * corrections such as waste and counts).
 */
export async function foodCost(dataId: string, p: Period): Promise<{ currency: string; sales_minor: number; recipe_cost_minor: number; actual_cost_minor: number; recipe_pct: number | null; actual_pct: number | null; rows: FoodCostRow[] }> {
  const [sales, sold] = await Promise.all([itemSales(dataId, p), soldRows(dataId, p)]);
  const lines = sold.flatMap((r) => [...(r.product_id ? [{ product_id: r.product_id, qty: Number(r.qty) }] : []), ...parseList<ChosenModifier>(r.modifiers).flatMap((m) => (m.product_id ? [{ product_id: m.product_id, qty: Number(r.qty) }] : []))]);
  // The till's own rule for breaking a kit up, so recipe use and stock use count the same ingredients.
  const need = new Map<string, number>();
  for (const l of (await ledgerHints(dataId, lines)).items) need.set(l.product_id, (need.get(l.product_id) ?? 0) + l.qty);
  const moved = await query<{ product_id: string; q: string }>(
    `SELECT product_id, SUM(CASE WHEN kind = 'consume' THEN qty WHEN kind = 'receive' THEN -qty WHEN kind = 'adjust' THEN -qty ELSE 0 END) AS q FROM stock_movements
      WHERE user_id = $1 AND created_at >= $2 AND created_at < $3 AND ((ref_kind = 'pos_sale' AND kind IN ('consume', 'receive')) OR kind = 'adjust') GROUP BY product_id LIMIT 5000`,
    [dataId, p.from.toISOString(), p.to.toISOString()]
  );
  const used = new Map(moved.map((m) => [m.product_id, Number(m.q)]));
  const ids = [...need.keys()];
  const info = ids.length > 0 ? await query<{ id: string; name: string; unit: string | null; cost_minor: string | number | null; track_stock: boolean }>(`SELECT id, name, unit, cost_minor, track_stock FROM products WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, ids]) : [];
  const rows = info
    .filter((i) => i.track_stock)
    .map((i): FoodCostRow => {
      const recipe = Math.round((need.get(i.id) ?? 0) * 1000) / 1000;
      const actual = used.get(i.id) ?? 0;
      const diff = Math.round((actual - recipe) * 1000) / 1000;
      return { product_id: i.id, name: i.name, unit: i.unit, recipe_qty: recipe, used_qty: actual, variance_qty: diff, variance_minor: Math.round(diff * Number(i.cost_minor ?? 0)) };
    })
    .sort((a, b) => Math.abs(b.variance_minor) - Math.abs(a.variance_minor) || a.name.localeCompare(b.name));
  const actual = sales.total_cost_minor + rows.reduce((s, r) => s + r.variance_minor, 0);
  return { currency: sales.currency, sales_minor: sales.total_sales_minor, recipe_cost_minor: sales.total_cost_minor, actual_cost_minor: actual, recipe_pct: sales.food_cost_pct, actual_pct: foodCostPct(actual, sales.total_sales_minor), rows };
}

export interface VoidRow {
  id: string;
  tab_number: string;
  name: string;
  qty: number;
  value_minor: number;
  reason: string | null;
  sent: boolean;
  voided_at: string;
}

export async function voids(dataId: string, p: Period): Promise<{ currency: string; count: number; value_minor: number; sent_value_minor: number; rows: VoidRow[] }> {
  const { currency } = await getContext(dataId);
  const raw = await query<{ id: string; number: string; name: string; qty: number; unit_minor: string | number; modifiers: string; void_reason: string | null; fired_at: string | Date | null; voided_at: string | Date }>(
    `SELECT i.id, t.number, i.name, i.qty, i.unit_minor, i.modifiers, i.void_reason, i.fired_at, i.voided_at FROM rest_tab_items i JOIN rest_tabs t ON t.id = i.tab_id AND t.user_id = i.user_id WHERE i.user_id = $1 AND i.status = 'void' AND i.voided_at >= $2 AND i.voided_at < $3 ORDER BY i.voided_at DESC LIMIT 1000`,
    [dataId, p.from.toISOString(), p.to.toISOString()]
  );
  const rows = raw.map((r): VoidRow => ({ id: r.id, tab_number: r.number, name: r.name, qty: Number(r.qty), value_minor: lineTotal({ qty: Number(r.qty), unit_minor: Number(r.unit_minor), modifiers: parseList<ChosenModifier>(r.modifiers) }), reason: r.void_reason, sent: r.fired_at !== null, voided_at: new Date(r.voided_at).toISOString() }));
  return { currency, count: rows.length, value_minor: rows.reduce((s, r) => s + r.value_minor, 0), sent_value_minor: rows.filter((r) => r.sent).reduce((s, r) => s + r.value_minor, 0), rows };
}
