import { describe, expect, it } from "vitest";
import { defaultChart } from "../chart";
import { assertBalanced, claimPaymentEntry, invoiceIssueEntry, depreciationEntry, donationEntry, donationRefundEntry, expenseEntry, expenseReclassEntry, giftCardEntry, posCashEntry, posFloatEntry, posRefundEntry, posSaleEntry, posVarianceEntry, refundEntry, stockEntry } from "../rules";
import { ACCOUNT_KEYS, type AccountKey, type RuleEntry } from "../types";

function net(e: RuleEntry | null, account: AccountKey): number {
  if (!e) throw new Error("no entry");
  assertBalanced(e.lines);
  return e.lines.filter((l) => l.account === account).reduce((a, l) => a + l.debit - l.credit, 0);
}

describe("module posting rules", () => {
  it("every account role has exactly one seeded account", () => {
    expect(defaultChart().map((a) => a.key).sort()).toEqual([...ACCOUNT_KEYS].sort());
    expect(new Set(defaultChart().map((a) => a.code)).size).toBe(ACCOUNT_KEYS.length);
  });

  it("POS sale: split tender, tax, tip, cash rounding", () => {
    const e = posSaleEntry({
      id: "s", number: "POS-1", date: "2026-03-01", currency: "USD", tax_minor: 180, tip_minor: 200, rounding_minor: -2, total_minor: 2178,
      breakdown: [{ rate_id: "r", name: "VAT", tax_minor: 180 }],
      tenders: [{ method: "cash", amount_minor: 1000 }, { method: "card", amount_minor: 678 }, { method: "gift_card", amount_minor: 500 }],
    });
    expect(net(e, "cash_drawer")).toBe(1000);
    expect(net(e, "clearing")).toBe(678);
    expect(net(e, "gift_card_liability")).toBe(500);
    expect(net(e, "revenue")).toBe(-1800);
    expect(net(e, "tax_payable")).toBe(-180);
    expect(net(e, "other_income")).toBe(-200);
    expect(net(e, "rounding")).toBe(2);
  });

  it("POS sale with gift cards sold: their value is owed to the holder, not earned", () => {
    const base = { id: "s", number: "POS-2", date: "2026-03-01", currency: "USD", tax_minor: 100, tip_minor: 0, rounding_minor: 0, total_minor: 3100, breakdown: [{ rate_id: "r", name: "VAT", tax_minor: 100 }], tenders: [{ method: "card", amount_minor: 3100 }] };
    const e = posSaleEntry({ ...base, gift_card_minor: 2000 });
    expect(net(e, "clearing")).toBe(3100);
    expect(net(e, "gift_card_liability")).toBe(-2000);
    expect(net(e, "revenue")).toBe(-1000);
    expect(net(e, "tax_payable")).toBe(-100);
    // A card value larger than the sale's own net can never turn revenue negative.
    const clamped = posSaleEntry({ ...base, gift_card_minor: 9999 });
    expect(net(clamped, "gift_card_liability")).toBe(-3000);
    expect(net(clamped, "revenue")).toBe(0);
    // Nothing sold: exactly as before.
    expect(net(posSaleEntry(base), "revenue")).toBe(-3000);
  });

  it("POS sale paid with nothing posts nothing; a refund mirrors its tenders", () => {
    expect(posSaleEntry({ id: "s", number: null, date: "2026-03-01", currency: "USD", tax_minor: 0, tip_minor: 0, rounding_minor: 0, total_minor: 0, breakdown: [], tenders: [] })).toBeNull();
    const r = posRefundEntry({ id: "r", sale_number: "POS-1", date: "2026-03-02", currency: "USD", amount_minor: 990, tax_minor: 90, tenders: [{ method: "cash", amount_minor: 490 }, { method: "store_credit", amount_minor: 500 }] });
    expect(net(r, "discounts")).toBe(900);
    expect(net(r, "tax_payable")).toBe(90);
    expect(net(r, "cash_drawer")).toBe(-490);
    expect(net(r, "gift_card_liability")).toBe(-500);
  });

  it("donation and its refund net to zero", () => {
    const d = { id: "d", date: "2026-03-01", currency: "GBP", method: "card", total_minor: 2500 };
    expect(net(donationEntry(d), "clearing")).toBe(2500);
    expect(net(donationEntry({ ...d, method: "cheque" }), "bank")).toBe(2500);
    expect(net(donationEntry(d), "revenue") + net(donationRefundEntry(d), "revenue")).toBe(0);
    expect(net(donationEntry(d), "clearing") + net(donationRefundEntry(d), "clearing")).toBe(0);
  });

  it("depreciation", () => {
    const e = depreciationEntry({ id: "x", asset: "AST-1 CNC", period_key: "2026-02", date: "2026-02-28", currency: "USD", amount_minor: 5000 });
    expect(net(e, "exp_depreciation")).toBe(5000);
    expect(net(e, "accumulated_depreciation")).toBe(-5000);
  });

  it("customer returns reverse cost of goods sold; production moves do not touch it", () => {
    const m = { id: "m", qty: 2, unit_cost_minor: 400, currency: "USD", date: "2026-03-01" };
    expect(net(stockEntry({ ...m, kind: "receive", ref_kind: "pos_refund" }), "cogs")).toBe(-800);
    expect(net(stockEntry({ ...m, kind: "receive", ref_kind: "opening" }), "equity")).toBe(-800);
    expect(net(stockEntry({ ...m, kind: "receive", ref_kind: "opening" }), "inventory_adjustment")).toBe(0);
    expect(net(stockEntry({ ...m, kind: "receive", ref_kind: "manual" }), "inventory_adjustment")).toBe(-800);
    expect(net(stockEntry({ ...m, kind: "consume", ref_kind: "production_order" }), "cogs")).toBe(0);
    expect(net(stockEntry({ ...m, kind: "consume", ref_kind: "invoice" }), "cogs")).toBe(800);
  });

  it("refund key is the total already posted, so racing syncs collide", () => {
    const base = { id: "p", invoice_number: "INV-1", date: "2026-03-07", currency: "USD", provider: "stripe" };
    const a = refundEntry({ ...base, amount_minor: 50, cumulative_minor: 50, from_minor: 0 });
    const b = refundEntry({ ...base, amount_minor: 100, cumulative_minor: 100, from_minor: 0 });
    expect(a?.source_event_id).toBe(b?.source_event_id);
  });
});

describe("till cash, gift card void and employee claims", () => {
  it("cash movements, float and variance balance and use their own accounts", () => {
    const c = { id: "m", date: "2026-03-04", currency: "USD", amount_minor: 500 };
    const out = posCashEntry({ ...c, kind: "pay_out", reason: "Milk" });
    expect([net(out, "exp_general"), net(out, "cash_drawer")]).toEqual([500, -500]);
    expect(net(posCashEntry({ ...c, kind: "pay_in" }), "bank")).toBe(-500);
    expect([net(posCashEntry({ ...c, kind: "drop" }), "bank"), net(posCashEntry({ ...c, kind: "drop" }), "cash_drawer")]).toEqual([500, -500]);
    expect(posCashEntry({ ...c, kind: "other" })).toBeNull();
    const s = { id: "s", register: "Till", date: "2026-03-04", currency: "USD" };
    expect([net(posVarianceEntry({ ...s, variance_minor: -90 }), "cash_over_short"), net(posVarianceEntry({ ...s, variance_minor: -90 }), "cash_drawer")]).toEqual([90, -90]);
    expect(posVarianceEntry({ ...s, variance_minor: 0 })).toBeNull();
    expect(net(posFloatEntry({ ...s, delta_minor: -200 }), "bank")).toBe(200);
  });
  it("a voided gift card leaves the liability", () => {
    const g = { id: "g", kind: "void", amount_minor: -700, currency: "USD", date: "2026-03-04" };
    expect([net(giftCardEntry({ ...g, sold: false }), "gift_card_liability"), net(giftCardEntry({ ...g, sold: false }), "promotions")]).toEqual([700, -700]);
    expect(net(giftCardEntry({ ...g, sold: true }), "other_income")).toBe(-700);
  });
  it("claim expenses are owed to the employee until they are reimbursed", () => {
    const e = { id: "e", date: "2026-03-04", currency: "USD", category: "meals", amount_minor: 1000, tax_minor: 100 };
    expect([net(expenseEntry({ ...e, owed_to_employee: true }), "employee_payable"), net(expenseEntry({ ...e, owed_to_employee: true }), "bank")]).toEqual([-1100, 0]);
    expect(net(expenseEntry(e), "bank")).toBe(-1100);
    const p = { id: "c", title: "Trip", date: "2026-03-05", currency: "USD", amount_minor: 1100, from_minor: 0 };
    expect([net(claimPaymentEntry({ ...p, method: "bank_transfer" }), "employee_payable"), net(claimPaymentEntry({ ...p, method: "bank_transfer" }), "bank")]).toEqual([1100, -1100]);
    expect(net(claimPaymentEntry({ ...p, method: "payroll" }), "payroll_payable")).toBe(-1100);
    expect(claimPaymentEntry({ ...p, amount_minor: 0, method: null })).toBeNull();
    expect(net(expenseReclassEntry({ id: "e", date: "2026-03-05", currency: "USD", owed_minor: -1100, n: 0 }), "employee_payable")).toBe(1100);
  });
});

describe("invoice lines without tax", () => {
  it("a guest levy keeps its exact amount when the other lines include tax", () => {
    // 120.00 including 20% (net 100.00) and a levy of 6.00.
    const e = invoiceIssueEntry({
      id: "i", number: "INV-1", date: "2026-05-01", currency: "USD", subtotal_minor: 106_00, tax_minor: 20_00, total_minor: 126_00,
      lines: [{ description: "Stay", amount_minor: 120_00, kind: "revenue" }, { description: "Levy", amount_minor: 6_00, kind: "levy" }], breakdown: [{ rate_id: null, name: "VAT", tax_minor: 20_00 }],
    });
    expect(net(e, "revenue")).toBe(-100_00);
    expect(net(e, "tax_payable")).toBe(-26_00);
    expect(net(e, "ar")).toBe(126_00);
    const d = invoiceIssueEntry({ id: "d", number: "INV-2", date: "2026-05-01", currency: "USD", subtotal_minor: 50_00, tax_minor: 0, total_minor: 50_00, lines: [{ description: "Deposit", amount_minor: 50_00, kind: "deposit" }], breakdown: [] });
    expect(net(d, "deposits_held")).toBe(-50_00);
  });
});
