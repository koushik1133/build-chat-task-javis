import { describe, expect, it } from "vitest";
import {
  allocateProRata,
  allocateRefund,
  approvalsNeeded,
  cashVariance,
  countDenominations,
  discountAmount,
  expectedCash,
  parseRegisterSettings,
  priceCart,
  quickCashAmounts,
  refundAmounts,
  roundCash,
  settleTenders,
} from "../cart";

const line = (unit: number, qty = 1, extra: Record<string, unknown> = {}) => ({ name: "Item", qty, unit_minor: unit, tax_rate_bp: 1000, ...extra });

describe("discounts", () => {
  it("percent and amount, capped at the base", () => {
    expect(discountAmount(1000, { type: "percent", value: 10 })).toBe(100);
    expect(discountAmount(999, { type: "percent", value: 50 })).toBe(500); // half-up
    expect(discountAmount(1000, { type: "amount", value: 2500 })).toBe(1000);
    expect(discountAmount(1000, { type: "percent", value: 150 })).toBe(1000);
    expect(discountAmount(1000, { type: "amount", value: -5 })).toBe(0);
    expect(discountAmount(0, { type: "percent", value: 10 })).toBe(0);
  });
  it("allocates pro rata to the exact total", () => {
    expect(allocateProRata(100, [100, 100, 100])).toEqual([34, 33, 33]);
    expect(allocateProRata(10, [0, 50])).toEqual([0, 10]);
    expect(allocateProRata(500, [100, 100])).toEqual([100, 100]); // capped at the weights
    expect(allocateProRata(7, [3, 3, 3]).reduce((a, b) => a + b, 0)).toBe(7);
  });
  it("applies line discount, then cart discount, then extras — all before tax", () => {
    const t = priceCart({ lines: [line(1000, 2, { discount: { type: "percent", value: 10 } }), line(500)], cart_discount: { type: "amount", value: 300 }, extra_discounts: [{ label: "V", amount_minor: 200 }] });
    expect(t.subtotal_minor).toBe(2500);
    expect(t.lines[0].line_discount_minor).toBe(200);
    // after line discounts 1800 + 500 = 2300; cart 300 spread 1800:500
    expect(t.lines[0].cart_discount_minor + t.lines[1].cart_discount_minor).toBe(300);
    expect(t.manual_discount_minor).toBe(500);
    expect(t.extra_discount_minor).toBe(200);
    expect(t.discount_minor).toBe(700);
    expect(t.net_minor).toBe(1800);
    expect(t.tax_minor).toBe(180);
    expect(t.total_minor).toBe(1980);
  });
  it("discounts never take a line below zero", () => {
    const t = priceCart({ lines: [line(100)], cart_discount: { type: "amount", value: 5000 }, extra_discounts: [{ label: "V", amount_minor: 5000 }] });
    expect(t.net_minor).toBe(0);
    expect(t.total_minor).toBe(0);
    expect(t.discount_minor).toBe(100);
  });
});

describe("tax", () => {
  it("exclusive prices add tax", () => {
    const t = priceCart({ lines: [line(1000)] });
    expect([t.net_minor, t.tax_minor, t.total_minor]).toEqual([1000, 100, 1100]);
  });
  it("inclusive prices back tax out of the shelf price", () => {
    const t = priceCart({ lines: [line(1100)] }, { inclusive: true });
    expect([t.net_minor, t.tax_minor, t.total_minor]).toEqual([1000, 100, 1100]);
  });
  it("inclusive discount: the customer saves exactly the discount", () => {
    const t = priceCart({ lines: [line(1100)], cart_discount: { type: "amount", value: 110 } }, { inclusive: true });
    expect(t.total_minor).toBe(990);
    expect(t.tax_minor).toBe(90);
  });
  it("uses catalogue rates and builds a breakdown by rate", () => {
    const rates = [{ id: "gst", name: "GST", rate_bp: 500 }, { id: "pst", name: "PST", rate_bp: 700 }];
    const t = priceCart({ lines: [{ name: "A", qty: 1, unit_minor: 1000, tax_rate_ids: ["gst", "pst"] }, { name: "B", qty: 1, unit_minor: 2000, tax_rate_id: "gst" }] }, { rates });
    expect(t.tax_minor).toBe(50 + 70 + 100);
    expect(t.breakdown.map((b) => [b.name, b.tax_minor])).toEqual([["GST", 150], ["PST", 70]]);
  });
  it("tips are added after tax and never taxed", () => {
    const t = priceCart({ lines: [line(1000)], tip_minor: 150 });
    expect(t.tax_minor).toBe(100);
    expect(t.tip_minor).toBe(150);
    expect(t.total_minor).toBe(1250);
  });
  it("price overrides replace the unit price and are flagged", () => {
    const t = priceCart({ lines: [line(1000, 1, { override_minor: 800 })] });
    expect(t.lines[0].overridden).toBe(true);
    expect(t.lines[0].unit_minor).toBe(800);
    expect(t.lines[0].list_unit_minor).toBe(1000);
    expect(priceCart({ lines: [line(1000, 1, { override_minor: 1000 })] }).lines[0].overridden).toBe(false);
  });
});

describe("cash rounding", () => {
  it("nearest / up / down to an increment", () => {
    const r = { increment: 5, mode: "nearest" as const };
    expect(roundCash(1001, r)).toBe(1000);
    expect(roundCash(1002, r)).toBe(1000);
    expect(roundCash(1003, r)).toBe(1005);
    expect(roundCash(1005, r)).toBe(1005);
    expect(roundCash(1001, { increment: 5, mode: "up" })).toBe(1005);
    expect(roundCash(1004, { increment: 5, mode: "down" })).toBe(1000);
    expect(roundCash(1003, { increment: 1, mode: "nearest" })).toBe(1003);
    expect(roundCash(1003, null)).toBe(1003);
  });
});

describe("tenders", () => {
  const nearest5 = { increment: 5, mode: "nearest" as const };
  it("cash with change", () => {
    const r = settleTenders(1730, [{ method: "cash", amount_minor: 2000 }]);
    expect(r.ok && r.change_minor).toBe(270);
    expect(r.ok && r.payments[0]).toMatchObject({ amount_minor: 1730, tendered_minor: 2000, change_minor: 270 });
  });
  it("rounds only the cash part", () => {
    const r = settleTenders(1733, [{ method: "card", amount_minor: 1000 }, { method: "cash", amount_minor: 1000 }], nearest5);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rounding_minor).toBe(2); // 733 -> 735
    expect(r.total_minor).toBe(1735);
    expect(r.change_minor).toBe(265);
    expect(r.payments.map((p) => [p.method, p.amount_minor])).toEqual([["card", 1000], ["cash", 735]]);
  });
  it("card-only totals are not rounded", () => {
    const r = settleTenders(1733, [{ method: "card", amount_minor: 1733 }], nearest5);
    expect(r.ok && r.rounding_minor).toBe(0);
  });
  it("rejects over-tender on card, underpayment, empty and unnecessary cash", () => {
    expect(settleTenders(1000, [{ method: "card", amount_minor: 1200 }])).toMatchObject({ ok: false, code: "over_tender" });
    expect(settleTenders(1000, [{ method: "cash", amount_minor: 900 }])).toMatchObject({ ok: false, code: "underpaid", remaining_minor: 100 });
    expect(settleTenders(1000, [])).toMatchObject({ ok: false, code: "no_tender" });
    expect(settleTenders(1000, [{ method: "card", amount_minor: 1000 }, { method: "cash", amount_minor: 100 }])).toMatchObject({ ok: false, code: "cash_not_needed" });
    expect(settleTenders(1000, [{ method: "cash", amount_minor: 0 }])).toMatchObject({ ok: false, code: "invalid_amount" });
  });
  it("split across several cash tenders takes change from the last", () => {
    const r = settleTenders(1500, [{ method: "cash", amount_minor: 1000 }, { method: "cash", amount_minor: 1000 }]);
    expect(r.ok && r.payments.map((p) => [p.amount_minor, p.change_minor])).toEqual([[1000, 0], [500, 500]]);
  });
  it("zero total needs no tender", () => {
    expect(settleTenders(0, [])).toMatchObject({ ok: true, total_minor: 0 });
  });
  it("quick cash suggestions", () => {
    expect(quickCashAmounts(1730)).toEqual([1730, 2000, 5000, 10000]);
    expect(quickCashAmounts(0)).toEqual([]);
  });
});

describe("drawer", () => {
  it("expected = float + cash sales − cash refunds + pay-ins − pay-outs − drops", () => {
    expect(expectedCash({ opening_float_minor: 10000, cash_sales_minor: 5000, cash_refunds_minor: 700, pay_ins_minor: 1000, pay_outs_minor: 300, drops_minor: 4000 })).toBe(11000);
    expect(cashVariance(10950, 11000)).toBe(-50);
    expect(countDenominations({ "2000": 3, "500": 1, "5": 2, bad: 4, "100": -1 })).toBe(6510);
  });
});

describe("settings + approvals", () => {
  it("parses settings with safe defaults", () => {
    const s = parseRegisterSettings('{"oversell":"allow","rounding":{"increment":5,"mode":"up"},"tip_presets":[10,500,"x"]}');
    expect(s.oversell).toBe("allow");
    expect(s.rounding).toEqual({ increment: 5, mode: "up" });
    expect(s.tip_presets).toEqual([10]);
    expect(parseRegisterSettings("not json").oversell).toBe("block");
  });
  it("flags overrides and discounts over the threshold", () => {
    expect(approvalsNeeded(priceCart({ lines: [line(1000, 1, { override_minor: 500 })] }), { discount_approval_pct: 20 })).toEqual(["price_override"]);
    expect(approvalsNeeded(priceCart({ lines: [line(1000)], cart_discount: { type: "percent", value: 20 } }), { discount_approval_pct: 20 })).toEqual([]);
    expect(approvalsNeeded(priceCart({ lines: [line(1000)], cart_discount: { type: "percent", value: 25 } }), { discount_approval_pct: 20 })).toEqual(["discount_over_threshold"]);
  });
});

describe("refunds", () => {
  const lines = [{ qty: 3, total_minor: 1000, tax_minor: 91 }, { qty: 1, total_minor: 550, tax_minor: 50 }];
  it("partial refunds add up exactly to the line total", () => {
    const a = refundAmounts(lines, [{ line: 0, qty: 1 }]);
    const b = refundAmounts(lines, [{ line: 0, qty: 1 }], [1]);
    const c = refundAmounts(lines, [{ line: 0, qty: 1 }], [2]);
    expect(a[0].amount_minor + b[0].amount_minor + c[0].amount_minor).toBe(1000);
    expect(a[0].tax_minor + b[0].tax_minor + c[0].tax_minor).toBe(91);
    expect(c[0].amount_minor).toBe(334);
  });
  it("treats a line listed twice as one request (never refunds it twice)", () => {
    expect(() => refundAmounts(lines, [{ line: 1, qty: 1 }, { line: 1, qty: 1 }])).toThrow(/Only 1/);
    const merged = refundAmounts(lines, [{ line: 0, qty: 1 }, { line: 0, qty: 1 }]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ qty: 2, amount_minor: 666 });
  });
  it("refuses more than was sold", () => {
    expect(() => refundAmounts(lines, [{ line: 0, qty: 2 }], [2])).toThrow(/Only 1/);
    expect(() => refundAmounts(lines, [{ line: 5, qty: 1 }])).toThrow(/does not exist/);
  });
  it("returns to non-cash tenders first, cash last", () => {
    const pays = [{ id: "c", method: "cash", amount_minor: 500, refunded_minor: 0 }, { id: "k", method: "card", amount_minor: 1000, refunded_minor: 800 }];
    expect(allocateRefund(400, pays)).toEqual([{ payment_id: "k", method: "card", amount_minor: 200 }, { payment_id: "c", method: "cash", amount_minor: 200 }]);
    expect(() => allocateRefund(800, pays)).toThrow(/more than was paid/);
  });
});
