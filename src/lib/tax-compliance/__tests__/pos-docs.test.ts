import { describe, expect, it } from "vitest";
import { parsePosTaxLines, posPlaceOfSupply, refundBreakdown } from "../pos-docs";

const row = (name: string, rate_bp: number, rate_id: string | null = null) => ({ rate_id, name, rate_bp, compound: false, taxable_minor: 0, tax_minor: 0 });

describe("till refund tax breakdown", () => {
  const lines = parsePosTaxLines(JSON.stringify([
    { name: "Taxed", qty: 2, net_minor: 2000, tax_minor: 200, tax_rate_bp: 1000 },
    { name: "Zero", qty: 1, net_minor: 500, tax_minor: 0, tax_rate_bp: 0 },
    { name: "GST", qty: 1, net_minor: 1000, tax_minor: 181, tax_rate_bp: 1800 },
  ]));
  const rows = [row("VAT", 1000), row("CGST", 900), row("SGST", 900)];
  it("goes to the rates the refunded line carried and always sums to the refunded tax", () => {
    expect(refundBreakdown(rows, lines, [{ line: 0, qty: 1, amount_minor: 1100 }], 100)).toEqual([{ ...rows[0], taxable_minor: 1000, tax_minor: 100 }]);
    const gst = refundBreakdown(rows, lines, [{ line: 2, qty: 1, amount_minor: 1181 }], 181);
    expect(gst.map((r) => [r.name, r.taxable_minor])).toEqual([["CGST", 1000], ["SGST", 1000]]);
    expect(gst.reduce((s, r) => s + r.tax_minor, 0)).toBe(181);
    const mixed = refundBreakdown(rows, lines, [{ line: 0, qty: 1, amount_minor: 1100 }, { line: 1, qty: 1, amount_minor: 500 }, { line: 2, qty: 1, amount_minor: 1181 }], 281);
    expect(mixed.reduce((s, r) => s + r.tax_minor, 0)).toBe(281);
    expect(refundBreakdown(rows, lines, [{ line: 1, qty: 1, amount_minor: 500 }], 0)).toEqual([]);
  });
  it("the place of supply is the seller's own state", () => {
    const p = { user_id: "u", regime: "us_sales" as const, country: "US", state_province: "US-ca", registration_number: null, registration_type: "regular" as const, filing_frequency: "monthly" as const, e_invoicing_enabled: false, settings: {}, updated_at: "" };
    expect(posPlaceOfSupply(p as Parameters<typeof posPlaceOfSupply>[0])).toBe("CA");
    expect(posPlaceOfSupply({ ...p, regime: "india_gst", country: "IN", state_province: "Karnataka" } as Parameters<typeof posPlaceOfSupply>[0])).toBe("29");
    expect(posPlaceOfSupply(null)).toBeNull();
  });
});
