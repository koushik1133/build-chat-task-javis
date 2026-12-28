import { describe, expect, it } from "vitest";
import { buildJobBill, describeMinutes, type BillableProduct } from "../job-invoice";

const filter: BillableProduct = { id: "p1", name: "Filter", unit_price_minor: 1200, tax_rate_bp: 500, currency: "USD" };
const base = {
  number: "JOB-0001",
  title: "Boiler service",
  minutes: 90,
  rate: { rateMinor: 8500, currency: "USD" },
  parts: [{ product_id: "p1", qty: 2 }],
  products: new Map([["p1", filter]]),
  labourTax: { tax_rate_id: "tax-1", tax_rate_bp: 1000 },
  fallbackCurrency: "USD",
};

describe("buildJobBill", () => {
  it("prices labour at the customer rate, with the workspace default tax, plus parts", () => {
    const b = buildJobBill(base);
    expect(b.emptyReason).toBeNull();
    expect(b.notes).toEqual([]);
    expect(b.lines).toHaveLength(2);
    expect(b.lines[0]).toMatchObject({ qty: 1.5, unit_minor: 8500, tax_rate_bp: 1000, tax_rate_id: "tax-1" });
    expect(b.lines[0].description).toContain("JOB-0001");
    expect(b.lines[1]).toMatchObject({ qty: 2, unit_minor: 1200, tax_rate_bp: 500, product_id: "p1" });
    expect(b.currency).toBe("USD");
  });

  it("a visit booked at a set price charges that price plus parts, not labour by the hour", () => {
    const line = { description: "Home visit on 2026-12-25", qty: 1, unit_minor: 9000, tax_rate_bp: 1000 };
    for (const rateMinor of [8500, 0]) {
      const b = buildJobBill({ ...base, rate: { rateMinor, currency: "USD" }, booked: { line, currency: "USD" } });
      expect(b.lines.map((l) => [l.description, l.qty, l.unit_minor])).toEqual([["Home visit on 2026-12-25", 1, 9000], ["Filter", 2, 1200]]);
      expect(b.labourBilled).toBe(true);
      expect(b.emptyReason).toBeNull();
      expect(b.notes.join(" ")).toMatch(/price the customer booked.*1h 30m/);
    }
  });

  it("parts priced in another currency are left off a booked price, and the owner is told", () => {
    const line = { description: "Home visit", qty: 1, unit_minor: 9000, tax_rate_bp: 0 };
    const b = buildJobBill({ ...base, booked: { line, currency: "GBP" } });
    expect(b.currency).toBe("GBP");
    expect(b.lines).toEqual([line]);
    expect(b.notes.join(" ")).toMatch(/Parts were left off/);
  });

  it("never uses a pay rate: with no customer rate set, labour is left off and the owner is told", () => {
    const b = buildJobBill({ ...base, rate: { rateMinor: 0, currency: "USD" } });
    expect(b.lines).toHaveLength(1);
    expect(b.lines[0].product_id).toBe("p1");
    expect(b.notes).toHaveLength(1);
    expect(b.notes[0]).toMatch(/1h 30m/);
    expect(b.notes[0]).toMatch(/Billing settings/);
    expect(b.emptyReason).toBeNull();
  });

  it("no rate and no parts: nothing to bill, and it says why (never silent)", () => {
    const b = buildJobBill({ ...base, parts: [], rate: { rateMinor: 0, currency: "USD" } });
    expect(b.lines).toEqual([]);
    expect(b.emptyReason).toMatch(/labour rate/i);
  });

  it("no labour time and no parts: nothing to bill", () => {
    const b = buildJobBill({ ...base, parts: [], minutes: 0 });
    expect(b.lines).toEqual([]);
    expect(b.emptyReason).toMatch(/no labour time/i);
  });

  it("labour only: bills labour in the rate's currency", () => {
    const b = buildJobBill({ ...base, parts: [], rate: { rateMinor: 5000, currency: "EUR" } });
    expect(b.currency).toBe("EUR");
    expect(b.lines).toHaveLength(1);
    expect(b.lines[0]).toMatchObject({ qty: 1.5, unit_minor: 5000 });
  });

  it("parts priced in another currency than the rate: labour is not mixed in, and a note says so", () => {
    const b = buildJobBill({ ...base, rate: { rateMinor: 5000, currency: "EUR" } });
    expect(b.currency).toBe("USD");
    expect(b.lines).toHaveLength(1);
    expect(b.notes[0]).toMatch(/EUR/);
  });

  it("a labour line without a default tax rate carries no tax id", () => {
    const b = buildJobBill({ ...base, labourTax: { tax_rate_id: null, tax_rate_bp: 0 } });
    expect(b.lines[0]).toMatchObject({ tax_rate_bp: 0 });
    expect("tax_rate_id" in b.lines[0]).toBe(false);
  });

  it("a part that no longer exists is skipped with a note", () => {
    const b = buildJobBill({ ...base, parts: [{ product_id: "gone", qty: 1 }] });
    expect(b.lines).toHaveLength(1); // labour only
    expect(b.notes.join(" ")).toMatch(/no longer exists/);
  });

  it("describes minutes for people", () => {
    expect(describeMinutes(45)).toBe("45m");
    expect(describeMinutes(125)).toBe("2h 05m");
  });
});
