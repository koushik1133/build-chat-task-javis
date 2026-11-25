import { describe, expect, it } from "vitest";
import { parseIcsRanges } from "../ics";
import { peakUse } from "../hire";
import { addMonths, ageBucket, hireExtras, lateFee, nightRate, nightsOf, OwnershipInput, priceHire, quoteStay, refundShareBp, rentPeriods, splitByShare, ApplicationDecision, type StayRates } from "../pure";

const terms = { start_date: "2026-01-15", end_date: null, frequency: "monthly" as const, rent_day: 1, rent_minor: 310_00 };

describe("rent periods", () => {
  it("prorates the first part month by day, then charges full months", () => {
    const p = rentPeriods(terms, "2026-03-01");
    expect(p.map((x) => [x.start, x.end, x.amount_minor, x.prorated])).toEqual([
      ["2026-01-15", "2026-01-31", 170_00, true],
      ["2026-02-01", "2026-02-28", 310_00, false],
      ["2026-03-01", "2026-03-31", 310_00, false],
    ]);
  });
  it("prorates the last part month and stops", () => {
    const p = rentPeriods({ ...terms, end_date: "2026-02-14" }, "2026-12-31");
    expect(p).toHaveLength(2);
    expect(p[1]).toMatchObject({ start: "2026-02-01", end: "2026-02-14", amount_minor: 155_00, prorated: true });
  });
  it("starting on the rent day is never prorated; weekly periods are seven days", () => {
    expect(rentPeriods({ ...terms, start_date: "2026-01-01" }, "2026-01-01")[0]).toMatchObject({ amount_minor: 310_00, prorated: false });
    const w = rentPeriods({ ...terms, frequency: "weekly", start_date: "2026-01-05", end_date: "2026-01-14" }, "2026-02-01");
    expect(w.map((x) => [x.start, x.end, x.amount_minor])).toEqual([["2026-01-05", "2026-01-11", 310_00], ["2026-01-12", "2026-01-14", 132_86]]);
  });
  it("clamps month ends", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-03-31", -1)).toBe("2026-02-28");
  });
});

describe("late fees and ageing", () => {
  it("waits out the grace period and works on what is still owed", () => {
    const rule = { kind: "percent" as const, fixed_minor: 0, percent_bp: 500, grace_days: 5 };
    expect(lateFee(rule, "2026-01-01", 100_00, "2026-01-06")).toBe(0);
    expect(lateFee(rule, "2026-01-01", 100_00, "2026-01-07")).toBe(5_00);
    expect(lateFee(rule, "2026-01-01", 0, "2026-02-01")).toBe(0);
    expect(lateFee({ ...rule, kind: "fixed", fixed_minor: 25_00 }, "2026-01-01", 1, "2026-02-01")).toBe(25_00);
    expect(lateFee({ ...rule, kind: "none" }, "2026-01-01", 1, "2026-02-01")).toBe(0);
  });
  it("buckets by days late", () => {
    expect(["2026-03-01", "2026-02-28", "2026-01-30", "2026-01-29", "2025-12-30", "2025-11-30"].map((d) => ageBucket(d, "2026-03-01"))).toEqual(["current", "d1_30", "d1_30", "d31_60", "d61_90", "d90_plus"]);
  });
});

describe("owners", () => {
  it("splits without losing a cent and keeps the sign", () => {
    const m = splitByShare(100_01, [{ id: "a", share_bp: 3333 }, { id: "b", share_bp: 3333 }, { id: "c", share_bp: 3334 }]);
    expect([...m.values()].reduce((a, b) => a + b, 0)).toBe(100_01);
    const n = splitByShare(-99, [{ id: "a", share_bp: 5000 }, { id: "b", share_bp: 5000 }]);
    expect([...n.values()].reduce((a, b) => a + b, 0)).toBe(-99);
    expect(splitByShare(1000, [{ id: "a", share_bp: 6000 }]).get("a")).toBe(600);
  });
  it("refuses more than 100% and the same owner twice", () => {
    expect(OwnershipInput.safeParse({ owners: [{ owner_id: "a", share_bp: 6000 }, { owner_id: "b", share_bp: 5000 }] }).success).toBe(false);
    expect(OwnershipInput.safeParse({ owners: [{ owner_id: "a", share_bp: 100 }, { owner_id: "a", share_bp: 100 }] }).success).toBe(false);
  });
});

describe("applications", () => {
  it("a decline needs a written reason", () => {
    expect(ApplicationDecision.safeParse({ status: "declined" }).success).toBe(false);
    expect(ApplicationDecision.safeParse({ status: "declined", reason: "Let to an earlier applicant" }).success).toBe(true);
    expect(ApplicationDecision.safeParse({ status: "approved" }).success).toBe(true);
  });
});

const rates: StayRates = { nightly_minor: 100_00, weekend_minor: 120_00, cleaning_minor: 40_00, stay_tax_bp: 1000, guest_levy_minor: 2_00, min_nights: 2, max_nights: 14, max_guests: 4, length_rules: [{ min_nights: 7, discount_bp: 1000 }, { min_nights: 3, discount_bp: 500 }] };
describe("stays", () => {
  it("prices weekdays, weekends, the best length discount, cleaning, tax and levy", () => {
    // Wed 2026-06-03 to Sat 2026-06-06: Wed, Thu, Fri (weekend night).
    const r = quoteStay(rates, [], { check_in: "2026-06-03", check_out: "2026-06-06", guests: 2 });
    expect(r.ok && r.quote).toMatchObject({ nights_minor: 320_00, discount_minor: 16_00, cleaning_minor: 40_00, tax_minor: 34_40, levy_minor: 12_00, total_minor: 390_40 });
  });
  it("seasons replace the base rate; the later season wins an overlap", () => {
    const rules = [{ starts_on: "2026-06-01", ends_on: "2026-06-30", nightly_minor: 200_00, weekend_minor: null, min_nights: 3 }, { starts_on: "2026-06-10", ends_on: "2026-06-12", nightly_minor: 300_00, weekend_minor: 350_00, min_nights: null }];
    expect(nightRate(rates, rules, "2026-06-05")).toBe(200_00);
    expect(nightRate(rates, rules, "2026-06-11")).toBe(300_00);
    expect(nightRate(rates, rules, "2026-06-12")).toBe(350_00);
    expect(quoteStay(rates, rules, { check_in: "2026-06-03", check_out: "2026-06-05", guests: 1 })).toMatchObject({ ok: false, error: "min_nights", limit: 3 });
  });
  it("enforces the limits", () => {
    expect(quoteStay(rates, [], { check_in: "2026-06-03", check_out: "2026-06-04", guests: 1 })).toMatchObject({ error: "min_nights" });
    expect(quoteStay(rates, [], { check_in: "2026-06-03", check_out: "2026-07-04", guests: 1 })).toMatchObject({ error: "max_nights" });
    expect(quoteStay(rates, [], { check_in: "2026-06-03", check_out: "2026-06-06", guests: 5 })).toMatchObject({ error: "too_many_guests" });
    expect(quoteStay(rates, [], { check_in: "2026-06-06", check_out: "2026-06-03", guests: 1 })).toMatchObject({ error: "dates_invalid" });
    expect(quoteStay({ ...rates, nightly_minor: 0 }, [], { check_in: "2026-06-01", check_out: "2026-06-03", guests: 1 })).toMatchObject({ error: "not_priced" });
    expect(nightsOf("2026-02-27", "2026-03-02")).toEqual(["2026-02-27", "2026-02-28", "2026-03-01"]);
  });
  it("cancellation policies", () => {
    expect([refundShareBp("flexible", 1), refundShareBp("flexible", 0), refundShareBp("moderate", 5), refundShareBp("moderate", 2), refundShareBp("strict", 13), refundShareBp("strict", 6), refundShareBp("non_refundable", 90)]).toEqual([10_000, 0, 10_000, 5_000, 5_000, 0, 0]);
  });
});

describe("calendar feeds", () => {
  const ics = (body: string) => `BEGIN:VCALENDAR\r\n${body}\r\nEND:VCALENDAR`;
  it("reads all-day and timed events, unfolds lines, skips cancelled, transparent and broken ones", () => {
    const r = parseIcsRanges(ics(["BEGIN:VEVENT", "UID:a", "DTSTART;VALUE=DATE:20260601", "DTEND;VALUE=DATE:20260605", "SUMMARY:Reser", " ved\\, thanks", "END:VEVENT", "BEGIN:VEVENT", "DTSTART:20260610T150000Z", "DTEND:20260612T100000Z", "END:VEVENT", "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20260620", "STATUS:CANCELLED", "END:VEVENT", "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20260621", "TRANSP:TRANSPARENT", "END:VEVENT", "BEGIN:VEVENT", "DTSTART:nonsense", "END:VEVENT", "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20260701", "END:VEVENT"].join("\r\n")));
    expect(r.map((x) => [x.starts_on, x.ends_on])).toEqual([["2026-06-01", "2026-06-05"], ["2026-06-10", "2026-06-12"], ["2026-07-01", "2026-07-02"]]);
    expect(r[0].summary).toBe("Reserved, thanks");
  });
});

describe("hire", () => {
  const at = (s: string) => new Date(`2026-06-${s}:00Z`);
  it("charges days, then hours, never more than another day", () => {
    const r = { hourly_minor: 10_00, daily_minor: 60_00 };
    expect(priceHire(r, at("01T10:00"), at("01T13:00"))).toEqual({ days: 0, hours: 3, total_minor: 30_00 });
    expect(priceHire(r, at("01T10:00"), at("02T12:30"))).toEqual({ days: 1, hours: 3, total_minor: 90_00 });
    expect(priceHire(r, at("01T10:00"), at("01T18:00"))).toEqual({ days: 1, hours: 0, total_minor: 60_00 });
    expect(priceHire({ hourly_minor: 0, daily_minor: 60_00 }, at("01T10:00"), at("01T11:00"), 2)).toEqual({ days: 1, hours: 0, total_minor: 120_00 });
    expect(priceHire(r, at("02T10:00"), at("01T10:00"))).toBeNull();
    expect(priceHire({ hourly_minor: 0, daily_minor: 0 }, at("01T10:00"), at("02T10:00"))).toBeNull();
  });
  it("adds mileage over the allowance and late hours after half an hour's grace", () => {
    const r = { hourly_minor: 0, daily_minor: 1, included_per_day: 100, overage_minor: 50, late_hourly_minor: 20_00 };
    expect(hireExtras(r, { starts_at: at("01T10:00"), ends_at: at("03T10:00"), returned_at: at("03T10:20"), used: 260 })).toEqual({ overage_units: 60, overage_minor: 30_00, late_hours: 0, late_minor: 0 });
    expect(hireExtras(r, { starts_at: at("01T10:00"), ends_at: at("03T10:00"), returned_at: at("03T11:10"), used: null })).toEqual({ overage_units: 0, overage_minor: 0, late_hours: 2, late_minor: 40_00 });
    // Every unit of a booking is late.
    expect(hireExtras(r, { starts_at: at("01T10:00"), ends_at: at("03T10:00"), returned_at: at("03T11:10"), used: null, qty: 3 }).late_minor).toBe(120_00);
  });
  it("finds the busiest moment, not the sum of everything in the window", () => {
    expect(peakUse([{ from: 0, to: 10, qty: 2 }, { from: 10, to: 20, qty: 2 }], 0, 20)).toBe(2);
    expect(peakUse([{ from: 0, to: 11, qty: 2 }, { from: 10, to: 20, qty: 2 }], 0, 20)).toBe(4);
    expect(peakUse([{ from: 0, to: 5, qty: 3 }], 5, 9)).toBe(0);
  });
});
