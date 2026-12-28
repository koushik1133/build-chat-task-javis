import { describe, expect, it } from "vitest";
import { currencyForCountry } from "@/lib/i18n/country-currency";
import { isCurrencyCode } from "@/lib/i18n/format";

describe("currencyForCountry", () => {
  it("maps every country offered in onboarding except Other to a supported currency", () => {
    const offered = ["United States", "United Kingdom", "Canada", "Australia", "India", "Germany", "France", "Spain", "Mexico", "Brazil", "Singapore", "United Arab Emirates"];
    const want = ["USD", "GBP", "CAD", "AUD", "INR", "EUR", "EUR", "EUR", "MXN", "BRL", "SGD", "AED"];
    expect(offered.map(currencyForCountry)).toEqual(want);
    for (const code of want) expect(isCurrencyCode(code)).toBe(true);
  });

  it("accepts ISO country codes and ignores case and spacing", () => {
    expect(currencyForCountry("in")).toBe("INR");
    expect(currencyForCountry("  Japan ")).toBe("JPY");
  });

  it("returns null for Other, blank and unknown countries so the current choice is kept", () => {
    expect(currencyForCountry("Other")).toBeNull();
    expect(currencyForCountry("")).toBeNull();
    expect(currencyForCountry(undefined)).toBeNull();
    expect(currencyForCountry("Atlantis")).toBeNull();
  });
});
