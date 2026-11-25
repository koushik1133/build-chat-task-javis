import { describe, expect, it } from "vitest";
import { addMonths, bookValueAt, CODE128_PATTERNS, code128B, depreciationSchedule, disposalGainLoss, isMaintenanceDue, nextMaintenanceDue, previousPeriodKey } from "../pure";

const sum = (rows: Array<{ amount_minor: number }>) => rows.reduce((s, r) => s + r.amount_minor, 0);

describe("depreciation schedules", () => {
  it("straight line from the 1st of a month: equal months, total = cost − salvage", () => {
    const rows = depreciationSchedule({ cost_minor: 120_000, salvage_minor: 0, useful_life_months: 12, method: "straight_line", purchase_date: "2026-01-01" });
    expect(rows).toHaveLength(12);
    expect(rows.every((r) => r.amount_minor === 10_000)).toBe(true);
    expect(rows[11]).toMatchObject({ period_key: "2026-12", accumulated_minor: 120_000, book_value_minor: 0 });
  });

  it("mid-month start prorates the first month and finishes one month later", () => {
    const rows = depreciationSchedule({ cost_minor: 36_000, salvage_minor: 6_000, useful_life_months: 10, method: "straight_line", purchase_date: "2026-04-16" });
    // April has 30 days: 15 in service → half a month of 3000
    expect(rows[0]).toMatchObject({ period_key: "2026-04", amount_minor: 1500 });
    expect(rows[1].amount_minor).toBe(3000);
    expect(rows).toHaveLength(11);
    expect(rows[10]).toMatchObject({ period_key: "2027-02", amount_minor: 1500, book_value_minor: 6000 });
    expect(sum(rows)).toBe(30_000);
  });

  it("straight line never drifts on awkward amounts", () => {
    const rows = depreciationSchedule({ cost_minor: 100_001, salvage_minor: 1, useful_life_months: 7, method: "straight_line", purchase_date: "2026-03-01" });
    expect(sum(rows)).toBe(100_000);
    expect(Math.max(...rows.map((r) => r.amount_minor)) - Math.min(...rows.map((r) => r.amount_minor))).toBeLessThanOrEqual(1);
  });

  it("declining balance: front-loaded, switches to straight line, ends at salvage", () => {
    const rows = depreciationSchedule({ cost_minor: 100_000, salvage_minor: 10_000, useful_life_months: 24, method: "declining", purchase_date: "2026-01-01" });
    expect(rows[0].amount_minor).toBe(Math.round((100_000 * 2) / 24));
    expect(rows[0].amount_minor).toBeGreaterThan(rows[10].amount_minor);
    for (let i = 1; i < rows.length; i++) expect(rows[i].amount_minor).toBeLessThanOrEqual(rows[i - 1].amount_minor + 1);
    expect(rows[rows.length - 1].book_value_minor).toBe(10_000);
    expect(sum(rows)).toBe(90_000);
    expect(rows.length).toBeLessThanOrEqual(24);
  });

  it("disposal stops the schedule in the disposal month (prorated) and computes gain/loss", () => {
    const asset = { cost_minor: 120_000, salvage_minor: 0, useful_life_months: 12, method: "straight_line" as const, purchase_date: "2026-01-01" };
    const disposed = { ...asset, disposed_at: "2026-06-15T12:00:00Z" };
    const rows = depreciationSchedule(disposed);
    expect(rows.map((r) => r.period_key)).toEqual(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"]);
    expect(rows[5].amount_minor).toBe(5000);
    expect(bookValueAt(disposed, "2026-06")).toEqual({ accumulated_minor: 55_000, book_value_minor: 65_000 });
    expect(disposalGainLoss(disposed, 70_000)).toEqual({ book_value_minor: 65_000, gain_minor: 5_000 });
    expect(disposalGainLoss(disposed, 60_000).gain_minor).toBe(-5_000);
  });

  it("nothing to depreciate when salvage ≥ cost", () => {
    expect(depreciationSchedule({ cost_minor: 1000, salvage_minor: 1000, useful_life_months: 12, method: "straight_line", purchase_date: "2026-01-01" })).toEqual([]);
  });

  it("period helpers", () => {
    expect(addMonths("2026-11", 3)).toBe("2027-02");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(previousPeriodKey(new Date("2026-03-10T00:00:00Z"))).toBe("2026-02");
  });
});

describe("maintenance", () => {
  it("recurs from the done date and flags items due soon", () => {
    expect(nextMaintenanceDue("2026-01-01T00:00:00.000Z", 30)).toBe("2026-01-31T00:00:00.000Z");
    expect(nextMaintenanceDue("2026-01-01T00:00:00.000Z", null)).toBeNull();
    const now = new Date("2026-01-10T00:00:00Z").getTime();
    expect(isMaintenanceDue({ due_at: "2026-01-12T00:00:00Z", done_at: null }, now)).toBe(true);
    expect(isMaintenanceDue({ due_at: "2026-01-20T00:00:00Z", done_at: null }, now)).toBe(false);
    expect(isMaintenanceDue({ due_at: "2026-01-01T00:00:00Z", done_at: "2026-01-02T00:00:00Z" }, now)).toBe(false);
  });
});

describe("Code 128-B", () => {
  it("has 107 patterns of 11 modules (stop: 13)", () => {
    expect(CODE128_PATTERNS).toHaveLength(107);
    CODE128_PATTERNS.forEach((p, i) => expect(p.split("").map(Number).reduce((a, b) => a + b, 0), String(i)).toBe(i === 106 ? 13 : 11));
  });
  it("encodes start B, data, checksum and stop", () => {
    const m = code128B("AST-00001");
    // start + 9 chars + checksum = 11 symbols × 6 elements + stop 7
    expect(m).toHaveLength(11 * 6 + 7);
    expect(m.slice(0, 6).join("")).toBe(CODE128_PATTERNS[104]);
    // checksum: (104 + Σ value × position) mod 103
    const vals = [..."AST-00001"].map((c) => c.charCodeAt(0) - 32);
    const check = (104 + vals.reduce((s, v, i) => s + v * (i + 1), 0)) % 103;
    expect(m.slice(60, 66).join("")).toBe(CODE128_PATTERNS[check]);
    expect(() => code128B("é")).toThrow();
  });
});
