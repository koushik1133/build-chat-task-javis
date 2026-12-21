import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Stock counts: the expected quantity is captured when a line is COUNTED, so selling while you count is not mistaken
 * for shrinkage. Expected 10, sell 2, shelf shows 8: counted 8 against the live 8 is no variance (and the old code
 * took another 2 off and showed 6).
 */
const db = vi.hoisted(() => ({
  query: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown[]>>(async () => []),
  queryOne: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown>>(async () => null),
}));
vi.mock("@/lib/dsql", () => db);
vi.mock("@/lib/db/batch", () => ({ chunk: <T,>(a: T[]) => [a] }));
vi.mock("@/lib/inventory/locations", () => ({ ensureLevelsBackfilled: vi.fn(), getLocation: vi.fn() }));
vi.mock("@/lib/inventory/stock", () => ({ adjustStock: vi.fn() }));

import { saveCountLines } from "@/lib/inventory/counts";

describe("saveCountLines", () => {
  let lines: Array<{ id: string; product_id: string; expected_qty: number; counted_qty: number | null; product_name: string; product_sku: string | null }>;
  beforeEach(() => {
    db.query.mockReset();
    db.queryOne.mockReset();
    lines = [
      { id: "l1", product_id: "a", expected_qty: 10, counted_qty: null, product_name: "A", product_sku: null },
      { id: "l2", product_id: "b", expected_qty: 5, counted_qty: 5, product_name: "B", product_sku: null },
    ];
    db.queryOne.mockImplementation(async (sql: string) => (/FROM stock_counts c/.test(sql) ? { id: "c1", user_id: "org", location_id: "L1", status: "open", created_by: null, created_at: "", applied_at: null, location_name: "Shop" } : null));
    db.query.mockImplementation(async (sql: string) => {
      if (/FROM stock_count_lines l/.test(sql)) return lines;
      if (/FROM stock_levels WHERE/.test(sql)) return [{ product_id: "a", on_hand: 8 }];
      return [];
    });
  });

  it("re-takes the expected quantity from live stock when a line is counted", async () => {
    await saveCountLines("org", "c1", { lines: [{ product_id: "a", counted_qty: 8 }] });
    const upd = db.query.mock.calls.find((c) => /UPDATE stock_count_lines SET counted_qty = \$4, expected_qty = \$5/.test(String(c[0])));
    expect(upd?.[1]).toEqual(["org", "c1", "a", 8, 8]);
  });

  it("a line saved again with the same number is left alone (nobody counted it again)", async () => {
    await saveCountLines("org", "c1", { lines: [{ product_id: "b", counted_qty: 5 }] });
    expect(db.query.mock.calls.some((c) => /UPDATE stock_count_lines/.test(String(c[0])))).toBe(false);
  });

  it("clearing a line keeps its snapshot", async () => {
    lines[1].counted_qty = 5;
    await saveCountLines("org", "c1", { lines: [{ product_id: "b", counted_qty: null }] });
    const upd = db.query.mock.calls.find((c) => /UPDATE stock_count_lines SET counted_qty = \$4 WHERE/.test(String(c[0])));
    expect(upd?.[1]).toEqual(["org", "c1", "b", null]);
  });

  it("refuses a product that is not part of the count", async () => {
    await expect(saveCountLines("org", "c1", { lines: [{ product_id: "zzz", counted_qty: 1 }] })).rejects.toMatchObject({ code: "invalid" });
  });
});
