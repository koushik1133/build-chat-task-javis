import { describe, expect, it } from "vitest";
import { checkPaymentAmount, paymentNotice } from "@/components/billing/payment-form";

const invoice = { number: "INV-1", currency: "USD", outstanding_minor: 10_000 };

describe("what the screen says after recording a payment", () => {
  it("names the amount and the server's balance", () => {
    expect(paymentNotice(invoice, 3_000, { duplicate: false, invoice: { outstanding_minor: 2_000 } })).toBe("Recorded $30.00 on INV-1. $20.00 is still owed.");
    expect(paymentNotice(invoice, 10_000, { duplicate: false, invoice: { outstanding_minor: 0 } })).toContain("paid in full");
  });

  it("does not claim the amount now typed was recorded when the first submission had already got through", () => {
    const said = paymentNotice(invoice, 5_000, { duplicate: true, invoice: { outstanding_minor: 7_000 } });
    expect(said).toContain("had already been recorded");
    expect(said).toContain("$70.00 is still owed");
    expect(said).not.toContain("$50.00");
  });

  it("says what is wrong with an amount that has too many decimals", () => {
    expect(checkPaymentAmount("10.999", "USD", 10_000).error).toMatch(/no more decimals/);
    expect(checkPaymentAmount("-5", "USD", 10_000).error).toMatch(/positive/);
    expect(checkPaymentAmount("0", "USD", 10_000).error).toMatch(/more than/);
    expect(checkPaymentAmount("100.01", "USD", 10_000).error).toMatch(/balance/);
    expect(checkPaymentAmount("100", "USD", 10_000)).toEqual({ minor: 10_000, error: null });
  });
});
