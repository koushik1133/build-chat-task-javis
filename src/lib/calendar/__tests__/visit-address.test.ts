import { describe, expect, it } from "vitest";
import { parseVisitAddress } from "../visit-address";

describe("parseVisitAddress", () => {
  it("accepts a street plus a city", () => {
    const r = parseVisitAddress({ line1: " 12 Elm Street ", city: "Springfield", extra: "ignored" });
    expect(r).toEqual({ ok: true, address: { line1: "12 Elm Street", city: "Springfield" } });
  });

  it("accepts a street plus a postal code", () => {
    expect(parseVisitAddress({ line1: "12 Elm Street", postal_code: "12345" }).ok).toBe(true);
  });

  it("asks for an address when none was given", () => {
    expect(parseVisitAddress(undefined)).toEqual({ ok: false, error: "address_required" });
    expect(parseVisitAddress({})).toEqual({ ok: false, error: "address_required" });
    expect(parseVisitAddress({ line1: "   ", city: "" })).toEqual({ ok: false, error: "address_required" });
  });

  it("rejects an address a technician cannot drive to", () => {
    expect(parseVisitAddress({ city: "Springfield" })).toEqual({ ok: false, error: "address_invalid" });
    expect(parseVisitAddress({ line1: "12 Elm Street" })).toEqual({ ok: false, error: "address_invalid" });
    expect(parseVisitAddress({ line1: "ab", city: "X" })).toEqual({ ok: false, error: "address_invalid" });
    expect(parseVisitAddress("12 Elm Street, Springfield")).toEqual({ ok: false, error: "address_invalid" });
    expect(parseVisitAddress([])).toEqual({ ok: false, error: "address_invalid" });
  });

  it("strips markup brackets and control characters, and caps lengths", () => {
    const r = parseVisitAddress({ line1: "<b>12</b>\u0007 Elm\nStreet", city: "Spring\tfield", postal_code: "1".repeat(50) });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.address.line1).toBe("b 12 /b Elm Street");
      expect(r.address.city).toBe("Spring field");
      expect(r.address.postal_code).toHaveLength(20);
    }
  });

  it("strips the invisible direction controls that can make an address read differently from what was typed", () => {
    const r = parseVisitAddress({ line1: "12 \u202eteertS mlE\u202c", city: "Spring\u200bfield\u2066" });
    expect(r).toEqual({ ok: true, address: { line1: "12 teertS mlE", city: "Spring field" } });
  });

  it("ignores non-string values", () => {
    expect(parseVisitAddress({ line1: 12, city: { a: 1 } })).toEqual({ ok: false, error: "address_required" });
  });
});
