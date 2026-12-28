import { describe, expect, it } from "vitest";
import { fillFromProduct } from "@/lib/money/catalog-line";
import { phoneDigitsOf, likePattern } from "@/lib/crm/phone-search";

const haircut = { id: "p1", name: "Haircut", unit_price_minor: 4_500, currency: "USD", tax_rate_bp: 1_000 };

describe("fillFromProduct", () => {
  it("fills description, price, tax and the stock link from the catalogue", () => {
    expect(fillFromProduct(haircut, { currency: "usd", rates: [] })).toEqual({
      patch: { description: "Haircut", product_id: "p1", unit_minor: 4_500, tax_rate_bp: 1_000 },
      note: null,
    });
  });

  it("picks the catalogue tax rate of the same percentage and clears the loose percentage", () => {
    const { patch } = fillFromProduct(haircut, { currency: "USD", rates: [{ id: "r5", rate_bp: 500 }, { id: "r10", rate_bp: 1_000 }, { id: "rc", rate_bp: 1_000, compound: true }] });
    expect(patch).toMatchObject({ tax_rate_id: "r10", tax_rate_bp: 0 });
  });

  it("says so, and keeps the line's own tax, when no catalogue rate matches", () => {
    const { patch, note } = fillFromProduct(haircut, { currency: "USD", rates: [{ id: "r5", rate_bp: 500 }] });
    expect(patch).not.toHaveProperty("tax_rate_id");
    expect(patch).not.toHaveProperty("tax_rate_bp");
    expect(note).toMatch(/10% is not one of your tax rates/);
  });

  it("does not copy a price that is in another currency", () => {
    const { patch, note } = fillFromProduct({ ...haircut, currency: "EUR" }, { currency: "USD", rates: [] });
    expect(patch).not.toHaveProperty("unit_minor");
    expect(note).toMatch(/priced in EUR/);
  });
});

describe("phone search", () => {
  it("reads a typed number as its digits, however it is punctuated", () => {
    expect(phoneDigitsOf("+1 (555) 010-2030")).toBe("15550102030");
    expect(phoneDigitsOf("555.010")).toBe("555010");
  });
  it("leaves names, short digit runs and anything with letters to the name search", () => {
    expect(phoneDigitsOf("Room 12")).toBeNull();
    expect(phoneDigitsOf("12")).toBeNull();
    expect(phoneDigitsOf("ada@example.com")).toBeNull();
    expect(phoneDigitsOf("1".repeat(21))).toBeNull();
  });
  it("escapes the wildcards of a typed search", () => {
    expect(likePattern("50%_off\\")).toBe("%50\\%\\_off\\\\%");
  });
});
