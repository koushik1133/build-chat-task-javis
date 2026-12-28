import { describe, expect, it } from "vitest";
import { denominationsFor, fmtMinorMoney, inputMinor, isAmountDraft, isLegacyScale, minorPlaceholder, minorStep, minorToText, parseMinor, quickNotesFor, rescaleMinor, storedMinor } from "@/lib/money/minor";
import { minorToMajor as csvMajor } from "@/lib/accounting/csv";
import { resolveTemplate } from "@/lib/automations/render";
import { docMoney } from "@/lib/billing/doc-view";
import { toMoneyMinor } from "@/lib/import/run";
import { parseBankAmount } from "@/lib/ledger/pure";
import { decimal } from "@/lib/ledger/reports";
import { convertMinor } from "@/lib/money/fx";
import { formatMoney as formatItemMoney } from "@/lib/money/items";
import { fmtMinor } from "@/lib/pdf/quote-document";
import { quickCashAmounts } from "@/lib/pos/cart";
import { toMinor as recordMinor } from "@/lib/records/schema";
import { minorFromDecimal } from "@/lib/shipping/providers/http";
import { dec } from "@/lib/tax-compliance/einvoice/peppol-ubl";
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

describe("every formatter and parser follows the currency", () => {
  it("formats the same amount the same way everywhere", () => {
    expect([docMoney(1200, "JPY", "en"), docMoney(1234, "KWD", "en"), docMoney(125000, "USD", "en")]).toEqual(["¥1,200", "KWD\u00a01.234", "$1,250.00"]);
    expect([fmtMinor(1200, "JPY"), fmtMinor(-1234, "KWD"), fmtMinor(300625, "USD")]).toEqual(["1,200 JPY", "-1.234 KWD", "3,006.25 USD"]);
    for (const c of ["JPY", "KWD", "USD", "INR"]) expect([fmtMoney(123456, c), formatItemMoney(123456, c)]).toEqual([fmtMinorMoney(123456, c), fmtMinorMoney(123456, c)]);
    expect([decimal(-5, "USD"), decimal(1234, "JPY"), decimal(1234, "BHD")]).toEqual(["-0.05", "1234", "1.234"]);
    expect([csvMajor(123456, "USD"), csvMajor(123456, "JPY"), csvMajor(123456, "KWD")]).toEqual(["1234.56", "123456", "123.456"]);
    expect([dec(1234, "JPY"), dec(1234, "EUR")]).toEqual(["1234", "12.34"]);
    expect([resolveTemplate("{{event.data.total_minor | money}}", { event: { data: { total_minor: 1200, currency: "JPY" } } }), resolveTemplate("{{total_minor | money}}", { total_minor: 1250 })]).toEqual(["1200", "12.50"]);
  });
  it("parses typed, imported and bank amounts", () => {
    expect([inputMinor("1200", "JPY"), inputMinor("1.5", "KWD"), inputMinor("12.5", "USD"), inputMinor("", "USD"), inputMinor("x", "USD")]).toEqual([1200, 1500, 1250, 0, 0]);
    expect([toMoneyMinor("1,200", "JPY"), toMoneyMinor("1.234", "KWD"), toMoneyMinor("1200.5", "JPY"), toMoneyMinor("12.5")]).toEqual([1200, 1234, 1201, 1250]);
    expect([recordMinor("12.34"), recordMinor("1200", "JPY"), recordMinor(1.5, "KWD")]).toEqual([1234, 1200, 1500]);
    expect([parseBankAmount("1,200", 0), parseBankAmount("1.234", 3)]).toEqual([1200, 1234]);
    expect([minorFromDecimal("12.50", "USD"), minorFromDecimal("1200", "JPY"), minorFromDecimal(undefined, "USD")]).toEqual([1250, 1200, 0]);
  });
  it("converts between currencies with different decimals", () => {
    const rates = [{ base: "JPY", quote: "USD", rate: "0.0067" }, { base: "KWD", quote: "USD", rate: "3.25" }];
    expect(convertMinor(1000, "JPY", "USD", rates)).toBe(670);
    expect(convertMinor(1000, "KWD", "USD", rates)).toBe(325);
    expect(convertMinor(670, "USD", "JPY", rates)).toBe(1000);
  });
  it("the till: keypad, notes and coins", () => {
    expect([isAmountDraft("12.", "USD"), isAmountDraft("12.345", "USD"), isAmountDraft("12.", "JPY"), isAmountDraft("12.345", "KWD")]).toEqual([true, false, false, true]);
    expect([...denominationsFor("USD")]).toEqual([10000, 5000, 2000, 1000, 500, 200, 100, 50, 25, 10, 5, 1]);
    expect([...denominationsFor("JPY")]).toEqual([10000, 5000, 2000, 1000, 500, 100, 50, 10, 5, 1]);
    expect(quickCashAmounts(1730, quickNotesFor("USD"))).toEqual([1730, 2000, 5000, 10000]);
    expect(quickCashAmounts(1730, quickNotesFor("JPY"))).toEqual([1730, 2000, 5000, 10000]);
    expect(quickCashAmounts(1730, quickNotesFor("KWD"))).toEqual([1730, 2000, 5000, 10000, 20000]);
    expect([minorStep("USD"), minorStep("JPY"), minorStep("KWD"), minorPlaceholder("JPY"), minorPlaceholder("USD")]).toEqual(["0.01", "1", "0.001", "0", "0.00"]);
  });
});
