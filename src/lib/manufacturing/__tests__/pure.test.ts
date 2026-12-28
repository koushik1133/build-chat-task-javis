import { describe, expect, it } from "vitest";
import {
  absorbCompletion,
  assertNoCycle,
  backflushQty,
  BomCycleError,
  checkAvailability,
  componentRequirements,
  expandKitItems,
  kitAvailability,
  pickLots,
  planMrp,
  rollUpCost,
  varianceReport,
  type BomLite,
  type PlannerProduct,
} from "../pure";

const bom = (id: string, product_id: string, lines: BomLite["lines"], extra: Partial<BomLite> = {}): BomLite => ({ id, product_id, kind: "standard", output_qty: 1, yield_pct: 100, lines, operations: [], ...extra });
const line = (component_product_id: string, qty: number, scrap_pct = 0, optional = false) => ({ component_product_id, qty, scrap_pct, optional });

describe("cost roll-up", () => {
  it("rolls material (with scrap), labour and overhead for a single level", () => {
    const b = bom("b1", "table", [line("leg", 4, 0), line("top", 1, 10)], {
      operations: [{ seq: 10, name: "Assemble", setup_min: 30, run_min_per_unit: 30, labour_rate_minor: 6000 }],
    });
    const r = rollUpCost("table", new Map([["table", b]]), new Map([["leg", 500], ["top", 2000]]), { overheadPct: 10 });
    // material: 4×500 + 1.1×2000 = 4200; labour: (30+30)/60 × 6000 = 6000; overhead 10% of 10200 = 1020
    expect(r.material_minor).toBe(4200);
    expect(r.labour_minor).toBe(6000);
    expect(r.overhead_minor).toBe(1020);
    expect(r.total_minor).toBe(11220);
    expect(r.unit_cost_minor).toBe(11220);
    expect(r.tree.map((n) => n.source)).toEqual(["buy", "buy"]);
  });

  it("explodes sub-assemblies multi-level and divides by good units (output × yield)", () => {
    const frame = bom("bf", "frame", [line("rod", 2)], { output_qty: 2 }); // 2 rods → 2 frames: 1 rod/frame
    const chair = bom("bc", "chair", [line("frame", 1), line("seat", 1)], { output_qty: 4, yield_pct: 80 });
    const r = rollUpCost("chair", new Map([["frame", frame], ["chair", chair]]), new Map([["rod", 300], ["seat", 700], ["frame", 99999]]));
    // frame unit = 2×300/2 = 300; chair batch material = 1×300 + 1×700 = 1000 for 4×0.8 = 3.2 good
    expect(r.material_minor).toBe(1000);
    expect(r.unit_cost_minor).toBe(Math.round(1000 / 3.2));
    expect(r.tree[0].source).toBe("make");
    expect(r.tree[0].children[0].product_id).toBe("rod");
  });

  it("detects cycles", () => {
    const a = bom("a", "A", [line("B", 1)]);
    const b = bom("b", "B", [line("C", 1)]);
    const c = bom("c", "C", [line("A", 1)]);
    const graph = new Map([["A", a], ["B", b], ["C", c]]);
    expect(() => rollUpCost("A", graph, new Map())).toThrow(BomCycleError);
    expect(() => assertNoCycle("A", graph)).toThrow(/A → B → C → A/);
  });

  it("caps depth and warns instead of recursing forever", () => {
    const graph = new Map<string, BomLite>();
    for (let i = 0; i < 12; i++) graph.set(`P${i}`, bom(`b${i}`, `P${i}`, [line(`P${i + 1}`, 1)]));
    const r = rollUpCost("P0", graph, new Map([["P3", 50]]), { maxDepth: 3 });
    expect(r.warnings.join(" ")).toMatch(/Depth cap/);
    expect(r.unit_cost_minor).toBe(50);
  });
});

describe("requirements and availability", () => {
  it("adds yield loss and scrap and rounds up to whole units", () => {
    const b = bom("b", "W", [line("x", 2, 5), line("y", 0.5)], { output_qty: 1, yield_pct: 90 });
    const reqs = componentRequirements(b, 9);
    // 9 good / 0.9 = 10 batches → x: 20 × 1.05 = 21; y: 5
    expect(reqs).toEqual([{ product_id: "x", qty: 21, optional: false }, { product_id: "y", qty: 5, optional: false }]);
  });

  it("explodes phantom sub-assemblies through to their components", () => {
    const phantom = bom("p", "kitA", [line("screw", 4)], { kind: "phantom" });
    const b = bom("b", "W", [line("kitA", 1), line("panel", 2)]);
    expect(componentRequirements(b, 3, new Map([["kitA", phantom]]))).toEqual([{ product_id: "screw", qty: 12, optional: false }, { product_id: "panel", qty: 6, optional: false }]);
  });

  it("lists shortages; untracked components never block; optional ones do not fail the check", () => {
    const res = checkAvailability(
      [{ product_id: "a", qty: 10, optional: false }, { product_id: "b", qty: 4, optional: true }, { product_id: "c", qty: 100, optional: false }],
      new Map([["a", 6], ["b", 0]])
    );
    expect(res.ok).toBe(false);
    expect(res.shortages).toEqual([{ product_id: "a", required: 10, available: 6, short: 4, optional: false }, { product_id: "b", required: 4, available: 0, short: 4, optional: true }]);
    expect(res.buildable_ratio).toBeCloseTo(0.6);
    expect(checkAvailability([{ product_id: "b", qty: 4, optional: true }], new Map([["b", 0]])).ok).toBe(true);
  });
});

describe("kits", () => {
  const kit = { output_qty: 1, lines: [{ component_product_id: "cup", qty: 2 }, { component_product_id: "saucer", qty: 1 }, { component_product_id: "card", qty: 1, optional: true }] };
  it("availability = min over required components", () => {
    expect(kitAvailability(kit, new Map([["cup", 7], ["saucer", 5], ["card", 0]]))).toBe(3);
    expect(kitAvailability(kit, new Map([["cup", 7]]))).toBe(3);
    expect(kitAvailability(kit, new Map())).toBeNull();
    expect(kitAvailability(kit, new Map([["cup", -2], ["saucer", 5]]))).toBe(0);
  });
  it("expands kit lines into component lines and leaves other lines untouched", () => {
    const plain = { product_id: "mug", qty: 1, description: "Mug" };
    const out = expandKitItems([plain, { product_id: "set", qty: 3, description: "Set" }], new Map([["set", kit]]));
    expect(out[0]).toBe(plain);
    expect(out.slice(1).map((l) => [l.product_id, l.qty])).toEqual([["cup", 6], ["saucer", 3], ["card", 3]]);
    const same = [plain];
    expect(expandKitItems(same, new Map())).toBe(same);
  });
  it("does not loop on a self-containing kit", () => {
    const loop = { output_qty: 1, lines: [{ component_product_id: "set", qty: 1 }] };
    expect(expandKitItems([{ product_id: "set", qty: 1 }], new Map([["set", loop]]))).toEqual([{ product_id: "set", qty: 1 }]);
  });
});

describe("lot picking", () => {
  const lots = [
    { id: "l1", qty_on_hand: 5, expires_at: "2027-03-01T00:00:00Z", received_at: "2026-01-01T00:00:00Z" },
    { id: "l2", qty_on_hand: 5, expires_at: "2027-01-01T00:00:00Z", received_at: "2026-02-01T00:00:00Z" },
    { id: "l3", qty_on_hand: 5, expires_at: null, received_at: "2025-12-01T00:00:00Z" },
    { id: "l4", qty_on_hand: 0, expires_at: "2026-01-01T00:00:00Z", received_at: "2025-01-01T00:00:00Z" },
  ];
  it("FEFO: earliest expiry first, undated lots last, empty lots skipped", () => {
    const r = pickLots(lots, 12);
    expect(r.policy).toBe("fefo");
    expect(r.picks).toEqual([{ lot_id: "l2", qty: 5 }, { lot_id: "l1", qty: 5 }, { lot_id: "l3", qty: 2 }]);
    expect(r.short).toBe(0);
  });
  it("FIFO when nothing expires; reports the uncovered remainder", () => {
    const r = pickLots(lots.map((l) => ({ ...l, expires_at: null })), 20);
    expect(r.policy).toBe("fifo");
    expect(r.picks.map((p) => p.lot_id)).toEqual(["l3", "l1", "l2"]);
    expect(r.short).toBe(5);
  });
});

describe("completion costing", () => {
  const base = { qty_planned: 10, done_before: 0, material_minor: 10_000, labour_minor: 2_000, overhead_pct: 0, absorbed_minor: 0, issued_fraction: 1, scrap: 0 };
  it("full completion absorbs everything: unit = (material + labour + overhead) / good", () => {
    const r = absorbCompletion({ ...base, good: 10, final: true, overhead_pct: 10 });
    expect(r.overhead_minor).toBe(1200);
    expect(r.absorb_minor).toBe(13_200);
    expect(r.unit_cost_minor).toBe(1320);
  });
  it("partial completion absorbs its share; the final one takes the rest", () => {
    const first = absorbCompletion({ ...base, good: 4, final: false });
    expect(first.absorb_minor).toBe(4800);
    expect(first.unit_cost_minor).toBe(1200);
    const second = absorbCompletion({ ...base, good: 6, done_before: 4, absorbed_minor: 4800, labour_minor: 2_600, final: true });
    expect(second.absorb_minor).toBe(10_000 + 2_600 - 4800);
    expect(first.absorb_minor + second.absorb_minor).toBe(12_600);
  });
  it("scrap carries no cost: good units of the batch absorb it", () => {
    const r = absorbCompletion({ ...base, good: 8, scrap: 2, final: true });
    expect(r.unit_cost_minor).toBe(1500);
  });
  it("backflush issues just what the completed units need", () => {
    expect(backflushQty(20, 0, 4, 10)).toBe(8);
    expect(backflushQty(20, 8, 10, 10)).toBe(12);
    expect(backflushQty(21, 0, 5, 10)).toBe(11);
    expect(backflushQty(20, 25, 10, 10)).toBe(0);
  });
});

describe("variance", () => {
  it("reports material, labour and yield variance", () => {
    const v = varianceReport({
      qty_planned: 10,
      qty_completed: 9,
      qty_scrapped: 1,
      yield_pct: 100,
      components: [{ product_id: "a", qty_planned: 20, qty_issued: 22, std_cost_minor: 100, cost_minor: 2310 }],
      operations: [{ seq: 10, name: "Cut", setup_min: 0, run_min_per_unit: 6, labour_rate_minor: 6000 }],
      logs: [{ seq: 10, minutes: 75, rate_minor: 6000 }],
    });
    expect(v.material).toMatchObject({ planned: 2000, actual: 2310, variance: 310, pct: 15.5 });
    expect(v.labour).toMatchObject({ planned: 6000, actual: 7500, planned_minutes: 60, actual_minutes: 75 });
    expect(v.yield).toEqual({ planned_pct: 100, actual_pct: 90, variance_pct: -10 });
  });
});

describe("MRP-lite planner", () => {
  const now = "2026-11-11T00:00:00.000Z";
  const p = (id: string, on_hand: number, extra: Partial<PlannerProduct> = {}): PlannerProduct => ({ id, name: id, on_hand, reserved_other: 0, reorder_point: 0, track_stock: true, ...extra });
  it("nets demand, suggests whole batches to make and component purchases dated by lead time", () => {
    const table = bom("bt", "table", [line("leg", 4), line("top", 1)], { output_qty: 2 });
    const plan = planMrp({
      products: new Map([["table", p("table", 1)], ["leg", p("leg", 6, { preferred_supplier_id: "s1", unit_cost_minor: 50 })], ["top", p("top", 10)]]),
      bomsByProduct: new Map([["table", table]]),
      demand: [{ product_id: "table", qty: 4, due_at: "2026-11-30T00:00:00.000Z", ref: "ORD-1" }],
      now,
      defaultMakeDays: 2,
      defaultBuyDays: 7,
    });
    expect(plan.production).toHaveLength(1);
    expect(plan.production[0]).toMatchObject({ product_id: "table", qty: 4, due_at: "2026-11-30T00:00:00.000Z", start_at: "2026-11-28T00:00:00.000Z" });
    // 4 tables = 2 batches → 8 legs; 6 on hand → buy 2, order 7 days before the start
    expect(plan.purchases).toEqual([expect.objectContaining({ product_id: "leg", qty: 2, need_by: "2026-11-28T00:00:00.000Z", order_by: "2026-11-21T00:00:00.000Z", supplier_id: "s1" })]);
  });
  it("counts scheduled supply and respects reorder points; ignores untracked products", () => {
    const plan = planMrp({
      products: new Map([["bolt", p("bolt", 3, { reorder_point: 10 })], ["svc", p("svc", 0, { track_stock: false })]]),
      bomsByProduct: new Map(),
      demand: [{ product_id: "svc", qty: 5, due_at: null }],
      scheduledPurchases: [{ product_id: "bolt", qty: 4 }],
      now,
    });
    expect(plan.purchases).toEqual([expect.objectContaining({ product_id: "bolt", qty: 3 })]);
    expect(plan.production).toEqual([]);
  });
});
