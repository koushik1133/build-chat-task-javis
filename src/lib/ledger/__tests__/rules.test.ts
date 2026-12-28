import { describe, expect, it } from "vitest";
import {
  assertBalanced, billEntry, billPaymentEntry, computeBase, creditNoteEntry, expenseEntry, giftCardEntry, invoiceIssueEntry, isBalanced,
  paymentEntry, payrollEntry, refundEntry, reverseLines, scaleTo, settlementLines, splitInclusive, stockEntry, sumCredit, sumDebit,
} from "@/lib/ledger/rules";
import { UnbalancedEntryError, type RuleEntry, type RuleLine } from "@/lib/ledger/types";

const by = (e: RuleEntry | null, account: string) => (e?.lines ?? []).filter((l) => l.account === account);
const net = (ls: RuleLine[]) => ls.reduce((a, l) => a + l.debit - l.credit, 0);
function expectBalanced(e: RuleEntry | null): asserts e is RuleEntry {
  expect(e).not.toBeNull();
  if (!e) return;
  expect(isBalanced(e.lines)).toBe(true);
  expect(() => assertBalanced(e.lines)).not.toThrow();
  for (const l of e.lines) {
    expect(Number.isInteger(l.debit) && Number.isInteger(l.credit)).toBe(true);
    expect(l.debit >= 0 && l.credit >= 0).toBe(true);
    expect(l.debit > 0 && l.credit > 0).toBe(false);
  }
}

describe("invoice issue", () => {
  it("DR receivable, CR revenue per line, CR tax per rate (multi-rate)", () => {
    const e = invoiceIssueEntry({
      id: "i1", number: "INV-1", date: "2026-03-05", currency: "INR", subtotal_minor: 30000, tax_minor: 4200, total_minor: 34200,
      lines: [{ description: "Design", amount_minor: 10000 }, { description: "Build", amount_minor: 20000 }],
      breakdown: [{ rate_id: "cgst", name: "CGST 9%", tax_minor: 2700 }, { rate_id: "sgst", name: "SGST 5%", tax_minor: 1500 }],
    });
    expectBalanced(e);
    expect(net(by(e, "ar"))).toBe(34200);
    expect(by(e, "revenue").map((l) => l.credit)).toEqual([10000, 20000]);
    expect(by(e, "tax_payable").map((l) => [l.tax_rate_id, l.credit])).toEqual([["cgst", 2700], ["sgst", 1500]]);
    expect(e.source_event_id).toBe("issue");
  });

  it("tax-inclusive prices: line nets are backed out to the stored subtotal", () => {
    // Two lines at 1,190 gross with 19% VAT → subtotal 2,000, tax 380.
    const e = invoiceIssueEntry({
      id: "i2", number: "INV-2", date: "2026-03-05", currency: "EUR", subtotal_minor: 2000, tax_minor: 380, total_minor: 2380,
      lines: [{ description: "A", amount_minor: 1190 }, { description: "B", amount_minor: 1190 }], breakdown: [{ rate_id: "vat", name: "VAT 19%", tax_minor: 380 }],
    });
    expectBalanced(e);
    expect(sumCredit(by(e, "revenue"))).toBe(2000);
    expect(net(by(e, "ar"))).toBe(2380);
  });

  it("odd inclusive amounts still balance (residual to the largest line, never rounding drift)", () => {
    const e = invoiceIssueEntry({
      id: "i3", number: "INV-3", date: "2026-03-05", currency: "EUR", subtotal_minor: 2521, tax_minor: 479, total_minor: 3000,
      lines: [{ description: "A", amount_minor: 1000 }, { description: "B", amount_minor: 1000 }, { description: "C", amount_minor: 1000 }], breakdown: [{ rate_id: "vat", name: "VAT", tax_minor: 479 }],
    });
    expectBalanced(e);
    expect(sumCredit(by(e, "revenue"))).toBe(2521);
  });

  it("breakdown shorter than the tax total is topped up; discount, loyalty and gift-card lines route correctly", () => {
    const e = invoiceIssueEntry({
      id: "i4", number: "INV-4", date: "2026-03-05", currency: "USD", subtotal_minor: 9000, tax_minor: 900, total_minor: 9900,
      lines: [
        { description: "Goods", amount_minor: 8000 }, { description: "Gift card", amount_minor: 2500, kind: "gift_card" },
        { description: "Voucher", amount_minor: -1000 }, { description: "Loyalty points (50)", amount_minor: -500, kind: "loyalty" },
      ],
      breakdown: [{ rate_id: null, name: "Sales tax", tax_minor: 800 }],
    });
    expectBalanced(e);
    expect(sumCredit(by(e, "gift_card_liability"))).toBe(2500);
    expect(sumDebit(by(e, "discounts"))).toBe(1000);
    expect(sumDebit(by(e, "promotions"))).toBe(500);
    expect(sumCredit(by(e, "tax_payable"))).toBe(900);
  });

  it("zero invoice posts nothing", () => {
    expect(invoiceIssueEntry({ id: "z", number: "Z", date: "2026-01-01", currency: "USD", subtotal_minor: 0, tax_minor: 0, total_minor: 0, lines: [], breakdown: [] })).toBeNull();
  });
});

describe("payments, refunds, credit notes", () => {
  it("gateway payment hits clearing, manual hits bank, gift card relieves the liability", () => {
    for (const [provider, account] of [["stripe", "clearing"], ["manual", "bank"], ["gift_card", "gift_card_liability"]] as const) {
      const e = paymentEntry({ id: "p", invoice_number: "INV-1", date: "2026-03-06", currency: "USD", amount_minor: 5000, provider });
      expectBalanced(e);
      expect(net(by(e, account))).toBe(5000);
      expect(net(by(e, "ar"))).toBe(-5000);
    }
  });

  it("refund reverses cash and re-opens the receivable, keyed by the cumulative amount", () => {
    const e = refundEntry({ id: "p", invoice_number: "INV-1", date: "2026-03-07", currency: "USD", amount_minor: 1500, provider: "stripe", cumulative_minor: 1500 });
    expectBalanced(e);
    expect(net(by(e, "clearing"))).toBe(-1500);
    expect(net(by(e, "ar"))).toBe(1500);
    expect(e.source_event_id).toBe("cum:1500");
  });

  it("credit note: DR discounts + tax payable, CR receivable", () => {
    const e = creditNoteEntry({ id: "c", number: "CN-1", date: "2026-03-08", currency: "GBP", subtotal_minor: 1000, tax_minor: 200, total_minor: 1200, breakdown: [{ rate_id: "vat", name: "VAT", tax_minor: 200 }] });
    expectBalanced(e);
    expect(net(by(e, "ar"))).toBe(-1200);
    expect(net(by(e, "tax_payable"))).toBe(200);
  });

  it("FX settlement: receivable relieved at the booked rate, gain/loss on a base-only line", () => {
    // Booked at 1 EUR = 1.10 USD, paid when 1 EUR = 1.20 USD → gain of 10.00 USD on 100.00 EUR.
    const lines = settlementLines({ cash: "clearing", party: "ar", amount: 10000, direction: "receipt", fx: { bookedRate: 1.1, settleRate: 1.2 }, memo: "fx" });
    expect(isBalanced(lines)).toBe(true);
    const fx = lines.find((l) => l.account === "fx_gain_loss");
    expect(fx).toMatchObject({ debit: 0, credit: 0, base_credit: 1000, base_debit: 0 });
    const { residual } = computeBase(lines, 1.2);
    expect(residual).toBe(0);
    // Loss when the rate fell.
    const loss = settlementLines({ cash: "bank", party: "ap", amount: 10000, direction: "pay", fx: { bookedRate: 1.2, settleRate: 1.1 }, memo: "fx" });
    expect(loss.find((l) => l.account === "fx_gain_loss")).toMatchObject({ base_credit: 1000 });
    expect(computeBase(loss, 1.1).residual).toBe(0);
  });
});

describe("purchases, inventory, gift cards, payroll", () => {
  it("expense with input tax", () => {
    const e = expenseEntry({ id: "e", date: "2026-03-09", currency: "USD", category: "software", amount_minor: 1000, tax_minor: 100 });
    expectBalanced(e);
    expect(net(by(e, "exp_software"))).toBe(1000);
    expect(net(by(e, "tax_receivable"))).toBe(100);
    expect(net(by(e, "bank"))).toBe(-1100);
  });

  it("supplier bill splits stocked lines to GRNI and the rest to purchases; payment clears payables", () => {
    const b = billEntry({ id: "b", number: "BILL-1", date: "2026-03-10", currency: "USD", subtotal_minor: 3000, tax_minor: 300, total_minor: 3300, lines: [{ description: "Widgets", amount_minor: 2000, stocked: true }, { description: "Freight", amount_minor: 1000 }] });
    expectBalanced(b);
    expect(net(by(b, "grni"))).toBe(2000);
    expect(net(by(b, "purchases"))).toBe(1000);
    expect(net(by(b, "ap"))).toBe(-3300);
    const p = billPaymentEntry({ id: "bp", bill_number: "BILL-1", date: "2026-03-11", currency: "USD", amount_minor: 3300 });
    expectBalanced(p);
    expect(net(by(p, "ap"))).toBe(3300);
  });

  it("stock receipt clears GRNI, consumption books COGS at weighted average cost, adjustments both ways", () => {
    const r = stockEntry({ id: "m1", kind: "receive", qty: 10, unit_cost_minor: 200, currency: "USD", date: "2026-03-10", ref_kind: "purchase_order" });
    expectBalanced(r);
    expect(net(by(r, "grni"))).toBe(-2000);
    const c = stockEntry({ id: "m2", kind: "consume", qty: 3, unit_cost_minor: 215, currency: "USD", date: "2026-03-12" });
    expectBalanced(c);
    expect(net(by(c, "cogs"))).toBe(645);
    const down = stockEntry({ id: "m3", kind: "adjust", qty: -2, unit_cost_minor: 100, currency: "USD", date: "2026-03-12" });
    expectBalanced(down);
    expect(net(by(down, "inventory"))).toBe(-200);
    expect(stockEntry({ id: "m4", kind: "reserve", qty: 2, unit_cost_minor: 100, currency: "USD", date: "2026-03-12" })).toBeNull();
  });

  it("gift cards: sold cards post on the sale, promotional ones accrue, expiry is breakage", () => {
    expect(giftCardEntry({ id: "g", kind: "issue", amount_minor: 5000, currency: "USD", date: "2026-03-01", sold: true })).toBeNull();
    const promo = giftCardEntry({ id: "g", kind: "issue", amount_minor: 5000, currency: "USD", date: "2026-03-01", sold: false });
    expectBalanced(promo);
    const exp = giftCardEntry({ id: "g", kind: "expire", amount_minor: -1200, currency: "USD", date: "2026-03-01", sold: false });
    expectBalanced(exp);
    expect(net(by(exp, "gift_card_liability"))).toBe(1200);
    expect(giftCardEntry({ id: "g", kind: "redeem", amount_minor: -100, currency: "USD", date: "2026-03-01", sold: true })).toBeNull();
  });

  it("payroll accrual", () => {
    const e = payrollEntry({ from: "2026-03-01", to: "2026-03-31", currency: "USD", gross_minor: 500000 });
    expectBalanced(e);
    expect(e.source_id).toBe("2026-03-01:2026-03-31:USD");
  });
});

describe("helpers", () => {
  it("assertBalanced rejects unbalanced, negative, two-sided and single lines", () => {
    expect(() => assertBalanced([{ debit: 100, credit: 0 }, { debit: 0, credit: 99 }])).toThrow(UnbalancedEntryError);
    expect(() => assertBalanced([{ debit: -1, credit: 0 }, { debit: 0, credit: -1 }])).toThrow(UnbalancedEntryError);
    expect(() => assertBalanced([{ debit: 5, credit: 5 }, { debit: 0, credit: 0 }])).toThrow(UnbalancedEntryError);
    expect(() => assertBalanced([{ debit: 0, credit: 0 }])).toThrow(UnbalancedEntryError);
    expect(() => assertBalanced([{ debit: 0, credit: 0 }, { debit: 0, credit: 0 }])).toThrow(UnbalancedEntryError);
  });
  it("scaleTo hits the target exactly", () => {
    for (const [amts, target] of [[[333, 333, 334], 1000], [[1190, 1190], 2000], [[1, 1, 1], 2], [[0, 0], 50], [[500, -100], 300]] as const) {
      expect(scaleTo(amts, target).reduce((a, b) => a + b, 0)).toBe(target);
    }
  });
  it("reverseLines mirrors amounts", () => {
    const l = [{ debit: 10, credit: 0, base_debit: 11, base_credit: 0 }, { debit: 0, credit: 10, base_debit: 0, base_credit: 11 }];
    expect(reverseLines(l)).toEqual([{ debit: 0, credit: 10, base_debit: 0, base_credit: 11 }, { debit: 10, credit: 0, base_debit: 11, base_credit: 0 }]);
  });
  it("computeBase reports the rounding residual", () => {
    const { residual } = computeBase([{ debit: 1, credit: 0 }, { debit: 1, credit: 0 }, { debit: 0, credit: 2 }], 1.5);
    // 1×1.5 → 2 (half-up) twice = 4 debit vs 2×1.5 = 3 credit.
    expect(residual).toBe(1);
  });
  it("splitInclusive", () => {
    expect(splitInclusive(-11900, 1900)).toEqual({ net: 10000, tax: 1900 });
    expect(splitInclusive(500, 0)).toEqual({ net: 500, tax: 0 });
  });
});
