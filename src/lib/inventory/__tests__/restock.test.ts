import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  query: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown[]>>(async () => []),
  queryOne: vi.fn(async () => null),
  withRetry: vi.fn(async <T,>(fn: () => Promise<T>) => fn()),
}));
vi.mock("@/lib/dsql", () => db);
const hints = vi.hoisted(() => ({ ledgerHints: vi.fn(async (_d: string, items: unknown[]) => ({ items, lotTracked: new Set<string>() })) }));
vi.mock("@/lib/manufacturing/ledger-hooks", () => hints);
const stock = vi.hoisted(() => ({ returnToStock: vi.fn(async () => true) }));
vi.mock("@/lib/inventory/stock", () => stock);

import { netConsumed, planRestock, restockSoldGoods } from "@/lib/inventory/restock";

describe("net consumed and the restock plan (pure)", () => {
  const rows = [
    { product_id: "a", location_id: "L1", kind: "consume", qty: 5 },
    { product_id: "a", location_id: "L2", kind: "consume", qty: 2 },
    { product_id: "a", location_id: "L1", kind: "receive", qty: 3 }, // an earlier return already put 3 back at L1
    { product_id: "b", location_id: null, kind: "consume", qty: 1 },
    { product_id: "b", location_id: null, kind: "receive", qty: 1 }, // fully back
    { product_id: "c", location_id: "L1", kind: "reserve", qty: 9 }, // reservations are not consumption
  ];
  it("subtracts what came back and drops what is settled", () => {
    expect(netConsumed(rows)).toEqual([
      { product_id: "a", location_id: "L1", qty: 2 },
      { product_id: "a", location_id: "L2", qty: 2 },
    ]);
  });
  it("everything outstanding when no lines are given", () => {
    expect(planRestock(netConsumed(rows), null).reduce((s, p) => s + p.qty, 0)).toBe(4);
  });
  it("never more than was taken, spread over the locations it left from", () => {
    const plan = planRestock(netConsumed(rows), new Map([["a", 3]]));
    expect(plan).toEqual([
      { product_id: "a", location_id: "L1", qty: 2 },
      { product_id: "a", location_id: "L2", qty: 1 },
    ]);
    expect(planRestock(netConsumed(rows), new Map([["a", 99]])).reduce((s, p) => s + p.qty, 0)).toBe(4);
    expect(planRestock(netConsumed(rows), new Map([["zzz", 5]]))).toEqual([]);
  });
});

describe("restockSoldGoods", () => {
  beforeEach(() => {
    db.query.mockReset();
    stock.returnToStock.mockReset();
    stock.returnToStock.mockResolvedValue(true);
    hints.ledgerHints.mockClear();
  });
  const wire = (movements: unknown[], returns: Array<{ id: string }> = []) =>
    db.query.mockImplementation(async (sql: string) => (/FROM return_requests/.test(sql) ? returns : /FROM stock_movements/.test(sql) ? movements : []));

  it("restocks only what was consumed for the invoice, at the location it left from", async () => {
    wire([{ product_id: "a", location_id: "L1", kind: "consume", qty: 4 }]);
    const out = await restockSoldGoods("org", { invoiceId: "inv", orderId: "o1", ref: { kind: "order", id: "o1" } });
    expect(out.restocked).toEqual([{ product_id: "a", location_id: "L1", qty: 4 }]);
    expect(stock.returnToStock).toHaveBeenCalledWith("org", "a", 4, "L1", expect.objectContaining({ kind: "order", id: "o1" }));
  });

  it("an untracked product has no consume movement, so nothing is restocked and nothing is switched on", async () => {
    wire([]);
    const out = await restockSoldGoods("org", { invoiceId: "inv", orderId: "o1", ref: { kind: "order", id: "o1" } });
    expect(out.restocked).toEqual([]);
    expect(stock.returnToStock).not.toHaveBeenCalled();
  });

  it("a second restock after a return already put the goods back restocks nothing", async () => {
    wire(
      [
        { product_id: "a", location_id: "L1", kind: "consume", qty: 2 },
        { product_id: "a", location_id: "L1", kind: "receive", qty: 2 },
      ],
      [{ id: "ret1" }]
    );
    const out = await restockSoldGoods("org", { invoiceId: "inv", orderId: "o1", ref: { kind: "order", id: "o1" } });
    expect(out.restocked).toEqual([]);
    // The query looks at receipts of this order and of its returns.
    const sql = String(db.query.mock.calls.find((c) => /FROM stock_movements/.test(String(c[0])))?.[0]);
    expect(sql).toMatch(/ref_kind = 'order' AND ref_id = \$3 AND kind = 'receive'/);
    expect(sql).toMatch(/ref_kind = 'return' AND ref_id = ANY/);
  });

  it("a kit goes back as its components (the consume rows are the components)", async () => {
    hints.ledgerHints.mockResolvedValueOnce({ items: [{ product_id: "wheel", qty: 8 }, { product_id: "frame", qty: 2 }], lotTracked: new Set() });
    wire([
      { product_id: "wheel", location_id: null, kind: "consume", qty: 8 },
      { product_id: "frame", location_id: null, kind: "consume", qty: 2 },
    ]);
    const out = await restockSoldGoods("org", { invoiceId: "inv", orderId: "o1", lines: [{ product_id: "bike", qty: 2 }], ref: { kind: "return", id: "r1" } });
    expect(out.restocked.map((r) => [r.product_id, r.qty])).toEqual([["frame", 2], ["wheel", 8]]);
    expect(stock.returnToStock).not.toHaveBeenCalledWith("org", "bike", expect.anything(), expect.anything(), expect.anything());
  });

  it("a damaged return is not put back on the shelf", async () => {
    wire([{ product_id: "a", location_id: null, kind: "consume", qty: 3 }]);
    const out = await restockSoldGoods("org", { invoiceId: "inv", orderId: "o1", lines: [{ product_id: "a", qty: 2 }], ref: { kind: "return", id: "r1" }, condition: "damaged" });
    expect(out.held_back).toBe(2);
    expect(stock.returnToStock).not.toHaveBeenCalled();
  });

  it("an order without an invoice has nothing to restock", async () => {
    const out = await restockSoldGoods("org", { invoiceId: null, orderId: "o1", ref: { kind: "order", id: "o1" } });
    expect(out.restocked).toEqual([]);
    expect(db.query).not.toHaveBeenCalled();
  });
});
