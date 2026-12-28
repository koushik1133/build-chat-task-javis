import { beforeEach, describe, expect, it, vi } from "vitest";

const sent: string[] = [];
vi.mock("@/lib/dsql", () => ({
  query: vi.fn(async (sql: string) => {
    sent.push(sql);
    return [];
  }),
  queryOne: vi.fn(async () => null),
}));
vi.mock("@/lib/table-exists", () => ({ tableExists: vi.fn(async () => true) }));

const day = new Date("2026-12-22T00:00:00Z");
const windows = { thisStart: day, lastStart: day, nextStart: day, dayStart: day, dayEnd: day };

describe("home income queries", () => {
  beforeEach(() => {
    sent.length = 0;
  });

  it("does not count money spent from a gift card or store credit a second time", async () => {
    const { loadIncome } = await import("../income");
    await loadIncome("org", windows, ["invoices", "pos"]);
    const invoices = sent.find((s) => s.includes("FROM invoice_payments p"));
    const till = sent.find((s) => s.includes("FROM pos_sales s"));
    expect(invoices).toContain("COALESCE(p.provider, '') <> 'gift_card'");
    expect(till).toContain("method IN ('gift_card', 'store_credit') AND status <> 'voided'");
    expect(till).toContain("- COALESCE(g.stored_minor, 0))");
  });
});
