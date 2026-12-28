import { beforeEach, describe, expect, it, vi } from "vitest";
import { computeTotals } from "@/lib/money/tax";

/** A part refund with no return behind it gives each tax rate the invoice charged its own share. */
const db = vi.hoisted(() => ({ query: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown[]>>(async () => []) }));
vi.mock("@/lib/dsql", () => ({ ...db, queryOne: vi.fn(async () => null), withRetry: vi.fn(), transaction: vi.fn() }));
const tax = vi.hoisted(() => ({ inclusive: false }));
const rates = [
  { id: "std", name: "Standard", rate_bp: 2000 },
  { id: "low", name: "Reduced", rate_bp: 500 },
];
vi.mock("@/lib/money/tax-rates", () => ({ resolveDocumentTotals: vi.fn(async (_d: string, items: never[]) => computeTotals(items, rates, { inclusive: tax.inclusive })) }));

import { creditLinesByRate, shareOut } from "@/lib/money/credit-notes";
import type { LineItem } from "@/lib/money/items";

const line = (unit_minor: number, tax_rate_id?: string): LineItem => ({ description: "Goods", qty: 1, unit_minor, tax_rate_bp: 0, ...(tax_rate_id ? { tax_rate_id } : {}), product_id: "p1" });
// 100.00 at 20% and 100.00 at 5%: 120.00 + 105.00 = 225.00 charged.
const charged = (items: LineItem[], inclusive = false) => {
  const t = computeTotals(items, rates, { inclusive });
  return { id: "inv1", contact_id: null, items, total_minor: t.total_minor, tax_minor: t.tax_minor, tax_breakdown: t.breakdown };
};
const invoice = charged([line(10_000, "std"), line(10_000, "low")]);
const taxOf = (lines: LineItem[]) => computeTotals(lines, rates, { inclusive: tax.inclusive });
const at = (lines: LineItem[], id: string) => taxOf(lines).breakdown.find((b) => b.rate_id === id)?.tax_minor ?? 0;

beforeEach(() => {
  tax.inclusive = false;
  db.query.mockReset();
  db.query.mockResolvedValue([]);
});

describe("credit lines by tax rate", () => {
  it("shares a part refund between the rates, each at its own", async () => {
    const lines = (await creditLinesByRate("d", invoice, 4500, "Refund", false))!;
    expect(taxOf(lines).total_minor).toBe(4500);
    // A fifth of each group: 24.00 holds 4.00 of 20% tax, 21.00 holds 1.00 of 5% tax. The average rate would report 12.5% on one line.
    expect(at(lines, "std")).toBe(400);
    expect(at(lines, "low")).toBe(100);
    expect(lines.every((l) => l.product_id === undefined)).toBe(true);
  });

  it("leaves what was already credited out of the split", async () => {
    db.query.mockResolvedValue([{ items: JSON.stringify([line(10_000, "std")]) }]);
    const lines = (await creditLinesByRate("d", invoice, 2100, "Refund", false))!;
    expect(at(lines, "std")).toBe(0);
    expect(at(lines, "low")).toBe(100);
  });

  it("credits exactly the amount when prices include tax, with untaxed goods too", async () => {
    tax.inclusive = true;
    const lines = (await creditLinesByRate("d", charged([line(1200, "std"), line(500)], true), 999, "Refund", true))!;
    expect(taxOf(lines).total_minor).toBe(999);
    expect(at(lines, "std")).toBeGreaterThan(0);
  });

  it("leaves a single rate invoice to the usual lines", async () => {
    expect(await creditLinesByRate("d", charged([line(100, "std"), line(200, "std")]), 50, "Refund", false)).toBeNull();
  });

  it("does not use today's rates on an invoice that was charged at others", async () => {
    // The 20% rate was 25% when this was invoiced: 125.00 + 105.00.
    expect(await creditLinesByRate("d", { ...invoice, total_minor: 23_000, tax_minor: 3000 }, 4600, "Refund", false)).toBeNull();
    // Same total, but the tax was recorded under other headings.
    const elsewhere = { ...invoice, tax_breakdown: invoice.tax_breakdown.map((b) => ({ ...b, rate_id: `other:${b.rate_id}` })) };
    expect(await creditLinesByRate("d", elsewhere, 4500, "Refund", false)).toBeNull();
  });

  it("splits without losing a unit", () => {
    expect(shareOut(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(shareOut(5, [0, 0])).toEqual([0, 0]);
  });
});
