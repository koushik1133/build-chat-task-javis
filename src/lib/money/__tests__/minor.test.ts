import { describe, expect, it } from "vitest";
import { fmtMinorMoney, isLegacyScale, minorToText, parseMinor, rescaleMinor, storedMinor } from "@/lib/money/minor";
import { fmtMoney } from "@/lib/money/format";
import { convertAmount, mapCardRows, parseAmountToMinor, rescalePolicy } from "@/lib/spend/pure";
import { DEFAULT_POLICY } from "@/lib/spend/types";
import { salaryLabel } from "@/lib/recruiting/types";

describe("minor units per currency", () => {
  it("reads and writes zero, two and three digit currencies", () => {
    expect(parseMinor("1,200", "JPY")).toBe(1200);
    expect(parseMinor("1200.50", "JPY")).toBeNull();
    expect(parseMinor("12.50", "USD")).toBe(1250);
    expect(parseMinor("1.234", "KWD")).toBe(1234);
    expect(parseMinor("1.234", "USD")).toBeNull();
    expect(parseMinor("x", "USD")).toBeNull();
    expect([minorToText(1200, "JPY"), minorToText(1250, "USD"), minorToText(1234, "KWD"), minorToText(null, "USD")]).toEqual(["1200", "12.50", "1.234", ""]);
  });
  it("formats two-digit currencies exactly as before", () => {
    for (const v of [0, 5, 123456, -250]) expect(fmtMinorMoney(v, "USD")).toBe(fmtMoney(v, "USD"));
    expect(fmtMinorMoney(1200, "JPY")).toMatch(/1,?200$/);
  });
  it("rescales hundredths once, only where the marker is missing", () => {
    expect(rescaleMinor(120000, 2, 0)).toBe(1200);
    expect(rescaleMinor(1234, 2, 3)).toBe(12340);
    expect(rescaleMinor(150, 2, 0)).toBe(2);
    expect(rescaleMinor(-150, 2, 0)).toBe(-2);
    expect(storedMinor(120000, "JPY", null)).toBe(1200);
    expect(storedMinor(1200, "JPY", 0)).toBe(1200);
    expect(storedMinor(1250, "USD", null)).toBe(1250);
    expect([isLegacyScale("JPY", null), isLegacyScale("JPY", 0), isLegacyScale("USD", null), isLegacyScale(null, null)]).toEqual([true, false, false, false]);
  });
});

describe("modules use the currency's own minor units", () => {
  it("spend: foreign amounts, card statements and policies", () => {
    expect(convertAmount(1200, "JPY", "USD", 0.0067)).toEqual({ amount_minor: 804, fx_rate: "0.0067" });
    expect(convertAmount(1000, "USD", "JPY", 150)?.amount_minor).toBe(1500);
    expect(convertAmount(1000, "USD", "EUR", 0.9)?.amount_minor).toBe(900);
    expect(parseAmountToMinor("¥1,200", "JPY")).toBe(1200);
    const rows = mapCardRows([{ date: "2026-03-04", merchant: "Shop", amount: "1200", currency: "JPY" }, { date: "2026-03-04", merchant: "Shop", amount: "12.00", currency: "" }], ["date", "merchant", "amount", "currency"], { currency: "USD" });
    expect(rows.rows.map((r) => [r.currency, r.amount_minor])).toEqual([["JPY", 1200], ["USD", 1200]]);
    const jpy = rescalePolicy(DEFAULT_POLICY, 2, 0);
    expect(jpy.receipt_required_above_minor).toBe(25);
    expect(rescalePolicy(jpy, 0, 2).receipt_required_above_minor).toBe(DEFAULT_POLICY.receipt_required_above_minor);
  });
  it("recruiting: salary labels", () => {
    const base = { salary_max_minor: null, salary_period: "year" as const };
    expect(salaryLabel({ ...base, salary_min_minor: 6_000_000, salary_currency: "JPY" })).toBe("JPY from 6,000,000 / year");
    expect(salaryLabel({ ...base, salary_min_minor: 6_000_000, salary_currency: "USD" })).toBe("USD from 60,000 / year");
  });
});
