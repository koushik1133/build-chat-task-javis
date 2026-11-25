import { describe, expect, it } from "vitest";
import { cancellationOutcome, coveredCount, depositAmount, depositRemaining, dueDates, instalmentCharge, nextRetryAt, splitAmount } from "../pure";

describe("deposit amounts", () => {
  it("percent rounds half up and never passes the price", () => {
    expect(depositAmount({ deposit_mode: "percent", percent_bp: 2000, amount_minor: null }, 9999)).toBe(2000);
    expect(depositAmount({ deposit_mode: "percent", percent_bp: 10_000, amount_minor: null }, 500)).toBe(500);
    expect(depositAmount({ deposit_mode: "percent", percent_bp: 2000, amount_minor: null }, null)).toBe(0);
  });
  it("fixed is capped by a known price", () => {
    expect(depositAmount({ deposit_mode: "fixed", percent_bp: null, amount_minor: 5000 }, 3000)).toBe(3000);
    expect(depositAmount({ deposit_mode: "fixed", percent_bp: null, amount_minor: 5000 }, null)).toBe(5000);
    expect(depositAmount({ deposit_mode: "none", percent_bp: null, amount_minor: 5000 }, 9000)).toBe(0);
  });
  it("remaining is what was not applied, refunded or kept", () => {
    expect(depositRemaining({ amount_minor: 1000, applied_minor: 300, refunded_minor: 200, forfeited_minor: 0 })).toBe(500);
  });
});

describe("cancellation", () => {
  const start = new Date("2026-06-10T10:00:00Z");
  it("the business cancelling always refunds", () => {
    expect(cancellationOutcome({ refundable: false, cutoff_hours: 24 }, "business", start, new Date("2026-06-10T09:00:00Z"))).toBe("refund");
  });
  it("a customer is refunded only outside the cutoff", () => {
    expect(cancellationOutcome({ refundable: true, cutoff_hours: 24 }, "customer", start, new Date("2026-06-09T10:00:00Z"))).toBe("refund");
    expect(cancellationOutcome({ refundable: true, cutoff_hours: 24 }, "customer", start, new Date("2026-06-09T10:00:01Z"))).toBe("forfeit");
    expect(cancellationOutcome({ refundable: false, cutoff_hours: 0 }, "customer", start, new Date("2026-06-01T10:00:00Z"))).toBe("forfeit");
  });
  it("a no show never gets it back", () => {
    expect(cancellationOutcome({ refundable: true, cutoff_hours: 0 }, "no_show", start, start)).toBe("forfeit");
  });
});

describe("instalments", () => {
  it("parts add up exactly", () => {
    expect(splitAmount(10_000, 3)).toEqual([3334, 3333, 3333]);
    expect(splitAmount(100, 7).reduce((a, b) => a + b, 0)).toBe(100);
    expect(() => splitAmount(2, 3)).toThrow();
  });
  it("months are anchored on the first day", () => {
    expect(dueDates(new Date("2026-01-31T00:00:00Z"), "month", 3).map((d) => d.toISOString().slice(0, 10))).toEqual(["2026-01-31", "2026-02-28", "2026-03-31"]);
    expect(dueDates(new Date("2026-01-01T00:00:00Z"), "two_weeks", 3).map((d) => d.toISOString().slice(0, 10))).toEqual(["2026-01-01", "2026-01-15", "2026-01-29"]);
  });
  it("never charges more than the instalment, what is owed, or the invoice balance", () => {
    expect(instalmentCharge([100, 100, 100], 2, 100, 200)).toBe(100);
    expect(instalmentCharge([100, 100, 100], 2, 150, 150)).toBe(50);
    expect(instalmentCharge([100, 100, 100], 2, 200, 100)).toBe(0);
    // A refund of the first payment is not collected again with the second.
    expect(instalmentCharge([100, 100, 100], 2, 0, 300)).toBe(100);
    expect(instalmentCharge([100, 100, 100], 3, 200, 30)).toBe(30);
  });
  it("counts what a paid total covers", () => {
    expect(coveredCount([100, 100, 100], 0)).toBe(0);
    expect(coveredCount([100, 100, 100], 250)).toBe(2);
    expect(coveredCount([100, 100, 100], 300)).toBe(3);
  });
  it("retries on day 1, 3 and 7, then stops", () => {
    const due = new Date("2026-03-01T00:00:00Z");
    expect(nextRetryAt(due, 1, due)?.toISOString()).toBe("2026-03-02T00:00:00.000Z");
    expect(nextRetryAt(due, 3, due)?.toISOString()).toBe("2026-03-08T00:00:00.000Z");
    expect(nextRetryAt(due, 4, due)).toBeNull();
  });
});
