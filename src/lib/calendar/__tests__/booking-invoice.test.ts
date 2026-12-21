import { describe, expect, it } from "vitest";
import { invoiceBlock } from "../booking-invoice";

describe("invoiceBlock", () => {
  it("lets a priced confirmed or completed appointment be invoiced", () => {
    expect(invoiceBlock("completed", 5000, false)).toBeNull();
    expect(invoiceBlock("confirmed", 5000, false)).toBeNull();
  });
  it("blocks cancelled and no-show appointments", () => {
    expect(invoiceBlock("cancelled", 5000, false)).toMatch(/cancelled/);
    expect(invoiceBlock("no_show", 5000, false)).toMatch(/no-show/);
  });
  it("blocks an appointment with no price, with a way forward", () => {
    expect(invoiceBlock("completed", null, false)).toMatch(/no price/);
    expect(invoiceBlock("completed", 0, false)).toMatch(/Billing/);
  });
  it("never blocks one that already has a live invoice (it is shown instead)", () => {
    expect(invoiceBlock("completed", null, true)).toBeNull();
    expect(invoiceBlock("cancelled", 5000, true)).toBeNull();
  });
});
