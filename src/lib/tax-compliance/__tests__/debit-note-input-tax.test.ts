import { describe, expect, it, vi } from "vitest";

/** Goods returned to a supplier give back the input tax that was claimed on them. */
const db = vi.hoisted(() => ({
  query: vi.fn(async (sql: string): Promise<unknown[]> => {
    if (/FROM supplier_bills b/.test(sql)) return [{ id: "b1", number: "BILL-1", issued_at: "2026-02-03T00:00:00Z", created_at: "2026-02-03T00:00:00Z", currency: "GBP", subtotal_minor: 10000, tax_minor: 2000, supplier_name: null }];
    if (/FROM supplier_debit_notes/.test(sql)) return [{ id: "d1", number: "DN-1", created_at: "2026-02-10T00:00:00Z", currency: "GBP", subtotal_minor: 2500, tax_minor: 500 }];
    return [];
  }),
}));
vi.mock("@/lib/dsql", () => db);
vi.mock("@/lib/table-exists", () => ({ tableExists: vi.fn(async (t: string) => t === "supplier_bills" || t === "supplier_debit_notes") }));
vi.mock("@/lib/money/fx", () => ({ listFxRates: vi.fn(async () => []) }));
vi.mock("@/lib/money/settings", () => ({ getBillingSettings: vi.fn(async () => ({ reporting_currency: "GBP" })) }));
vi.mock("@/lib/tax-compliance/store", () => ({ getTaxProfile: vi.fn(async () => null) }));

import { loadReport } from "@/lib/tax-compliance/reports-data";

describe("input tax and debit notes", () => {
  it("is the bill's tax less the debit note's", async () => {
    const r = await loadReport("org1", "india_gst", "2026-02-01", "2026-02-28");
    expect(r.totals.gstr3b_itc).toBe(1500);
    expect(r.totals.gstr3b_purchases).toBe(7500);
  });
});
