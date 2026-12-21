import { describe, expect, it } from "vitest";
import { foldIncome, incomeSourcesFor, type IncomeRow } from "../income";

const row = (source: IncomeRow["source"], currency: string, thisMonth: number, lastMonth = 0, today = 0): IncomeRow => ({ source, currency, thisMonth, lastMonth, today });

describe("home income", () => {
  it("adds till sales and gifts to invoice payments, per source", () => {
    const t = foldIncome([row("invoices", "GBP", 10_000, 4_000, 0), row("pos", "GBP", 25_000, 5_000, 7_500), row("donations", "GBP", 2_000, 0, 0)], "GBP", []);
    expect(t.thisMonth).toBe(37_000);
    expect(t.lastMonth).toBe(9_000);
    expect(t.today).toBe(7_500);
    expect(t.bySource).toEqual({ invoices: 10_000, pos: 25_000, donations: 2_000 });
    expect(t.unconverted).toBe(0);
  });

  it("a shop with only till sales has revenue and takings, not zero", () => {
    const t = foldIncome([row("pos", "USD", 120_000, 0, 30_000)], "USD", []);
    expect(t.thisMonth).toBe(120_000);
    expect(t.today).toBe(30_000);
  });

  it("converts other currencies when a rate exists and counts the ones it cannot convert", () => {
    const rates = [{ base: "EUR", quote: "USD", rate: 1.1, as_of: "2026-12-01T00:00:00Z" }];
    const t = foldIncome([row("pos", "USD", 1_000), row("pos", "EUR", 1_000), row("invoices", "JPY", 500)], "USD", rates);
    expect(t.thisMonth).toBe(1_000 + 1_100);
    expect(t.unconverted).toBe(1);
  });

  it("only shows sources the role may see", () => {
    expect(incomeSourcesFor(() => true)).toEqual(["invoices", "donations", "pos"]);
    expect(incomeSourcesFor((a) => a === "pos")).toEqual(["pos"]);
    expect(incomeSourcesFor((a) => a === "billing")).toEqual(["invoices", "donations", "pos"]);
    expect(incomeSourcesFor(() => false)).toEqual([]);
  });
});
