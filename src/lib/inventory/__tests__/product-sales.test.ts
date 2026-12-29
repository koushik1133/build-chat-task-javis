import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(async () => null) }));
vi.mock("@/lib/dsql", () => ({ query: db.query, queryOne: db.queryOne, transaction: vi.fn(), withRetry: (f: () => unknown) => f(), isUndefinedColumn: () => false }));
vi.mock("@/lib/table-exists", () => ({ tableExists: async () => true }));
vi.mock("@/lib/tasks/repeat", async (orig) => ({ ...(await orig<typeof import("@/lib/tasks/repeat")>()), workspaceTimezone: async () => "America/New_York" }));

import type { LineItem } from "@/lib/money/items";
import { productSales, productSalesCsv, reorderPace } from "../product-sales";
import { creditDoc, daysLeft, documentLines, resolveRange } from "../product-sales-pure";

const NOW = new Date("2026-12-20T17:00:00Z");
const line = (over: Partial<LineItem> = {}): LineItem => ({ description: "Mug", qty: 1, unit_minor: 1000, tax_rate_bp: 0, product_id: "mug", ...over });
const product = (id: string, over: Record<string, unknown> = {}) => ({
  id, parent_id: null, name: id, sku: null, kind: "product", currency: "USD", cost_minor: 400, last_cost_minor: null, track_stock: true, stock_on_hand: 30, stock_reserved: 0,
  is_gift_card: null, is_kit: null, options: null, active: true, deleted_at: null, created_at: "2025-01-01T00:00:00Z", ...over,
});
const order = (id: string, items: LineItem[], over: Record<string, unknown> = {}) => {
  const sub = items.reduce((n, l) => n + l.qty * l.unit_minor, 0);
  return { id, currency: "USD", items: JSON.stringify(items), subtotal_minor: sub, tax_minor: 0, total_minor: sub, shipping_minor: 0, channel: null, invoice_id: null, inv_items: null, inv_currency: null, inv_subtotal: null, inv_tax: null, ...over };
};
const invoice = (id: string, items: LineItem[], over: Record<string, unknown> = {}) => ({ id, currency: "USD", items: JSON.stringify(items), subtotal_minor: items.reduce((n, l) => n + l.qty * l.unit_minor, 0), tax_minor: 0, ...over });

interface World { orders?: unknown[]; invoices?: unknown[]; sales?: unknown[]; credits?: unknown[]; products?: unknown[]; bom?: unknown[] }
function world(w: World) {
  db.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (/FROM orders o LEFT JOIN/.test(sql)) return params[3] ? [] : (w.orders ?? []);
    if (/FROM invoices i/.test(sql)) return params[3] ? [] : (w.invoices ?? []);
    if (/FROM pos_sales/.test(sql)) return w.sales ?? [];
    if (/FROM credit_notes/.test(sql)) return w.credits ?? [];
    if (/FROM boms/.test(sql)) return w.bom ?? [];
    if (/is_kit = TRUE/.test(sql)) return ((w.products ?? []) as Array<{ id: string; is_kit: boolean | null }>).filter((p) => p.is_kit && (params[1] as string[]).includes(p.id));
    if (/FROM products WHERE/.test(sql)) return w.products ?? [];
    return [];
  });
}
const run = async (w: World, range = {}) => {
  world(w);
  const r = await productSales("org1", range, NOW);
  if (!r.ok) throw new Error(r.detail);
  return r.report;
};
beforeEach(() => db.query.mockReset());

describe("lines of a document", () => {
  it("takes the tax out of prices that include it", () => {
    expect(documentLines([line({ unit_minor: 1200, tax_rate_bp: 2000 })], 1000, 200)[0].net_minor).toBeCloseTo(1000);
  });
  it("keeps prices that leave the tax out", () => {
    expect(documentLines([line({ tax_rate_bp: 2000 })], 1000, 200)[0].net_minor).toBe(1000);
  });
  it("shares a discount over the goods and leaves tips and shipping out of it", () => {
    const out = documentLines([line({ unit_minor: 3000 }), line({ product_id: "cup", unit_minor: 1000 }), { description: "Shipping", qty: 1, unit_minor: 500, tax_rate_bp: 0 }, { description: "Tip", qty: 1, unit_minor: 200, tax_rate_bp: 0 }, { description: "Discount", qty: 1, unit_minor: -400, tax_rate_bp: 0 }], 4300, 0);
    expect(out.map((l) => [l.product_id, Math.round(l.net_minor)])).toEqual([["mug", 2700], ["cup", 900], [null, 500]]);
  });
  it("shows a refund that names no product on its own", () => {
    expect(creditDoc([line({ product_id: undefined })], 700, 0, "USD")).toMatchObject({ lines: [], loose_minor: 700 });
  });
});

describe("the report", () => {
  it("counts a till sale once, from the sale, without the units that came back", async () => {
    const till = { product_id: "mug", name: "Mug", qty: 4, unit_minor: 1000, net_minor: 3600, tax_minor: 0, refunded_qty: 1 };
    const r = await run({ orders: [order("o1", [line({ qty: 4 })], { channel: "pos" })], sales: [{ order_id: "o1", items: JSON.stringify([till]) }], products: [product("mug")] });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ units: 3, net_minor: 2700, profit_minor: 1500, available: 30, units_per_day: 0.1, days_left: 300 });
  });

  it("reads only paid and fulfilled orders, and issued invoices no order points at", async () => {
    await run({});
    const sqls = db.query.mock.calls.map(([s]) => String(s));
    expect(sqls.find((s) => /FROM orders o LEFT JOIN/.test(s))).toMatch(/o\.status IN \('paid', 'fulfilled'\)/);
    const inv = db.query.mock.calls.find(([s]) => /FROM invoices i/.test(String(s)))!;
    expect(inv[0]).toMatch(/NOT EXISTS \(SELECT 1 FROM orders o WHERE o\.invoice_id = i\.id AND o\.user_id = i\.user_id\)/);
    expect(inv[1][4]).toEqual(["sent", "partially_paid", "overdue", "paid"]);
  });

  it("adds goods sold on an invoice and uses an order's invoice for what was charged", async () => {
    const r = await run({
      orders: [order("o1", [line({ unit_minor: 1200, tax_rate_bp: 2000 })], { invoice_id: "i1", tax_minor: 200, inv_items: JSON.stringify([line({ unit_minor: 1200, tax_rate_bp: 2000 })]), inv_currency: "USD", inv_subtotal: 1000, inv_tax: 200 })],
      invoices: [invoice("i2", [line({ qty: 5 })])], products: [product("mug")],
    });
    expect(r.rows[0]).toMatchObject({ units: 6, net_minor: 6000 });
    expect(r.not_moving).toEqual([]);
  });

  it("takes a credited product off and lists other refunds apart", async () => {
    const r = await run({
      invoices: [invoice("i1", [line({ qty: 5 })])], products: [product("mug")],
      credits: [invoice("c1", [line({ qty: 2 })]), invoice("c2", [line({ product_id: undefined, unit_minor: 300 })])],
    });
    // The mock answers for both the orders and the invoices page; only the invoice page asks, as there are no orders.
    expect(r.rows[0]).toMatchObject({ units: 3, net_minor: 3000 });
    expect(r.totals[0]).toMatchObject({ net_minor: 3000, refunds_minor: 300 });
  });

  it("keeps currencies apart and gives no profit without a cost in that currency", async () => {
    const r = await run({ invoices: [invoice("i1", [line()]), invoice("i2", [line()], { currency: "EUR" }), invoice("i3", [line({ product_id: "free" })])], products: [product("mug"), product("free", { cost_minor: 0 })] });
    expect(r.rows.map((x) => [x.name, x.currency, x.profit_minor]).sort()).toEqual([["free", "USD", null], ["mug", "EUR", null], ["mug", "USD", 600]]);
    expect(r.totals.find((t) => t.currency === "USD")).toMatchObject({ profit_minor: 600, profit_partial: true });
    expect(r.totals.find((t) => t.currency === "EUR")).toMatchObject({ profit_minor: null });
  });

  it("adds options up under their product", async () => {
    const r = await run({
      invoices: [invoice("i1", [line({ product_id: "s", qty: 2 }), line({ product_id: "m", qty: 1 })])],
      products: [product("tee", { options: "[]x", track_stock: false }), product("s", { parent_id: "tee", stock_on_hand: 4 }), product("m", { parent_id: "tee", stock_on_hand: 5 })],
    });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ product_id: "tee", units: 3, available: 9, profit_minor: 1800 });
    expect(r.not_moving).toEqual([]);
  });

  it("counts a kit's parts as leaving the shelf and costs the kit from them", async () => {
    const r = await run({
      invoices: [invoice("i1", [line({ product_id: "box", unit_minor: 5000 })])],
      products: [product("box", { is_kit: true, cost_minor: 0, track_stock: false }), product("mug"), product("lid")],
      bom: [{ product_id: "box", output_qty: 1, component_product_id: "mug", qty: 3, optional: false }],
    });
    expect(r.rows[0]).toMatchObject({ name: "box", profit_minor: 3800, available: null, days_left: null });
    expect(r.not_moving.map((x) => x.name)).toEqual(["lid"]);
  });

  it("lists stock that did not sell with the cash in it, but not services, gift cards, kits, empty shelves or new products", async () => {
    const r = await run({ products: [
      product("old"), product("nocost", { cost_minor: 0 }), product("svc", { kind: "service" }), product("card", { is_gift_card: true }), product("kit", { is_kit: true }), product("none", { stock_on_hand: 0 }),
      product("new", { created_at: "2026-12-15T00:00:00Z" }), product("gone", { deleted_at: "2026-01-01" }), product("off", { active: false }),
    ] });
    expect(r.not_moving.map((x) => [x.name, x.tied_up_minor])).toEqual([["old", 12000], ["nocost", null]]);
    expect(r.tied_up).toEqual([{ currency: "USD", amount_minor: 12000 }]);
  });

  it("asks for whole days on the workspace's calendar, for one workspace", async () => {
    await run({}, { from: "2026-12-01", to: "2026-12-02" });
    const [, params] = db.query.mock.calls.find(([s]) => /FROM orders o LEFT JOIN/.test(String(s)))!;
    expect(params.slice(0, 3)).toEqual(["org1", "2026-12-01T05:00:00.000Z", "2026-12-03T05:00:00.000Z"]);
    for (const [sql, p] of db.query.mock.calls) {
      expect(String(sql)).toMatch(/user_id = \$1/);
      expect(p[0]).toBe("org1");
    }
  });

  it("writes names that look like formulas as text", async () => {
    const r = await run({ invoices: [invoice("i1", [line()])], products: [product("mug", { name: "=HYPERLINK(1)" })] });
    expect(productSalesCsv(r)).toContain("'=HYPERLINK(1),,USD,1,10.00,6.00");
  });

  it("gives the reorder list its days left per option", async () => {
    world({ invoices: [invoice("i1", [line({ product_id: "s", qty: 10 })])], products: [product("s", { parent_id: "tee", stock_on_hand: 5 }), product("m", { parent_id: "tee" })] });
    expect(await reorderPace("org1", NOW)).toEqual({ s: 15 });
  });
});

describe("dates and pace", () => {
  it("defaults to 30 days and refuses more than 366 or the wrong way round", () => {
    expect(resolveRange(null, null, "2026-12-20")).toEqual({ ok: true, from: "2026-11-21", to: "2026-12-20", days: 30 });
    expect(resolveRange("2025-12-20", "2026-12-20", "2026-12-20")).toMatchObject({ ok: true, days: 366 });
    expect(resolveRange("2025-12-19", "2026-12-20", "2026-12-20")).toMatchObject({ ok: false });
    expect(resolveRange("2026-12-20", "2026-12-19", "2026-12-20")).toMatchObject({ ok: false });
  });
  it("rounds days left down and says nothing without sales", () => {
    expect([daysLeft(10, 3), daysLeft(0, 3), daysLeft(10, 0)]).toEqual([3, 0, null]);
  });
});
