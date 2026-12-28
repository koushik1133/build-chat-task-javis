import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
vi.mock("@/lib/dsql", () => ({ query: (...a: unknown[]) => query(...a), queryOne: vi.fn(), withRetry: (fn: () => unknown) => fn() }));

import { ledgerHints } from "../ledger-hooks";

beforeEach(() => {
  query.mockReset();
});

describe("stock ledger manufacturing hook", () => {
  it("returns the caller's own array untouched for ordinary products (one lookup, no kit read)", async () => {
    query.mockImplementation(async () => []);
    const items = [{ product_id: "p1", qty: 2 }];
    const out = await ledgerHints("o1", items);
    expect(out.items).toBe(items);
    expect(out.lotTracked.size).toBe(0);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("expands kits into components and flags lot-tracked components", async () => {
    query.mockImplementation(async (...args: unknown[]) => {
      const sql = String(args[0]);
      if (sql.includes("FROM boms")) return [{ product_id: "kit", output_qty: 1, component_product_id: "a", qty: 2, optional: false }, { product_id: "kit", output_qty: 1, component_product_id: "b", qty: 1, optional: true }];
      const ids = (args[1] as unknown[])[1] as string[];
      return [
        ...(ids.includes("kit") ? [{ id: "kit", is_kit: true, tracking: null }] : []),
        ...(ids.includes("a") ? [{ id: "a", is_kit: false, tracking: "lot" }] : []),
      ];
    });
    const out = await ledgerHints("o1", [{ product_id: "kit", qty: 3 }, { product_id: "x", qty: 1 }]);
    expect(out.items.map((i) => [i.product_id, i.qty])).toEqual([["a", 6], ["x", 1]]);
    expect([...out.lotTracked]).toEqual(["a"]);
  });

  it("falls back to the plain path when the manufacturing columns are missing", async () => {
    query.mockImplementation(async () => {
      throw new Error('column "is_kit" does not exist');
    });
    const items = [{ product_id: "p1", qty: 1 }];
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await ledgerHints("o1", items)).items).toBe(items);
    err.mockRestore();
  });
});
