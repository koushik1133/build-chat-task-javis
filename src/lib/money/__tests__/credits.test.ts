import { describe, expect, it } from "vitest";
import { crossedOverpayment, outstandingOf, refundDueOf, shownStatus } from "@/lib/money/credits";
import { instalmentsDue, reachedCount } from "@/lib/payment-plans/pure";

describe("what is owed after credit notes", () => {
  it("outstanding and money to give back", () => {
    expect(outstandingOf({ total_minor: 100, paid_minor: 30, credited_minor: 20 })).toBe(50);
    expect(outstandingOf({ total_minor: 100, paid_minor: 100, credited_minor: 30 })).toBe(0);
    expect(refundDueOf({ total_minor: 100, paid_minor: 100, credited_minor: 30 })).toBe(30);
    expect(outstandingOf({ total_minor: 100, paid_minor: 0, credited_minor: 0, status: "void" })).toBe(0);
    expect(shownStatus({ status: "paid", paid_minor: 0, credited_minor: 100 })).toBe("credited");
    expect(shownStatus({ status: "paid", paid_minor: 10, credited_minor: 90 })).toBe("paid");
  });

  it("only money that came in after a note is a crossing overpayment", () => {
    // Paid in full, then credited: owed back on the note, nothing crossed.
    expect(crossedOverpayment(100, 100, [{ id: "a", at: 1, net_minor: 100 }], [{ at: 2, amount_minor: 40 }])).toBe(0);
    // Credited, then a checkout opened before it is paid in full: 40 crossed.
    expect(crossedOverpayment(100, 100, [{ id: "a", at: 3, net_minor: 100 }], [{ at: 2, amount_minor: 40 }])).toBe(40);
    // Paid, credited, then a second payment: all of the second crossed.
    expect(crossedOverpayment(100, 140, [{ id: "a", at: 1, net_minor: 100 }, { id: "b", at: 3, net_minor: 40 }], [{ at: 2, amount_minor: 40 }])).toBe(40);
    // Without credits it is what came in above the total.
    expect(crossedOverpayment(100, 130, [], [])).toBe(30);
  });

  it("credits come off the last instalments", () => {
    expect(instalmentsDue([30, 30, 30], 30, 45)).toEqual([0, 30, 15]);
    expect(instalmentsDue([30, 30, 30], 0, 90)).toEqual([30, 30, 30]);
    expect(reachedCount([30, 30, 30], 40)).toBe(2);
    expect(reachedCount([30, 30, 30], 0)).toBe(0);
  });
});
