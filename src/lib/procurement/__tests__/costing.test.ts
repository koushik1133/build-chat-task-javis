import { describe, expect, it } from "vitest";
import { convertCostMinor, MissingExchangeRateError, netUnitMinor, netUnitMinorExact, productUnitCost } from "@/lib/procurement/costing";
import { planDebitNoteLines, debitNoteProgress } from "@/lib/procurement/debit-notes-pure";
import { debitNoteEntry } from "@/lib/procurement/debit-note-ledger";
import { deriveBillStatus } from "@/lib/procurement/pure";
import { sumCredit, sumDebit } from "@/lib/ledger/rules";

const vat20 = [{ id: "vat", name: "VAT", rate_bp: 2000, compound: false }];

describe("purchase cost: recoverable tax is not a cost", () => {
  it("prices that exclude tax are used as they are", () => {
    expect(netUnitMinor({ qty: 10, unit_minor: 1000, tax_rate_id: "vat" }, { inclusive: false, rates: vat20 })).toBe(1000);
  });
  it("tax-inclusive prices have the tax taken out", () => {
    // 1200 gross at 20% VAT = 1000 net
    expect(netUnitMinor({ qty: 10, unit_minor: 1200, tax_rate_id: "vat" }, { inclusive: true, rates: vat20 })).toBe(1000);
    expect(netUnitMinor({ qty: 1, unit_minor: 1050, tax_rate_bp: 500 }, { inclusive: true, rates: [] })).toBe(1000);
  });
  it("a line with no tax is unchanged even when prices are tax-inclusive", () => {
    expect(netUnitMinor({ qty: 3, unit_minor: 777 }, { inclusive: true, rates: vat20 })).toBe(777);
  });
  it("keeps the fraction for the conversion", () => {
    expect(netUnitMinorExact({ qty: 3, unit_minor: 100, tax_rate_bp: 2000 }, { inclusive: true, rates: [] })).toBeCloseTo(83.33, 1);
  });
});

describe("purchase cost: foreign currency is converted before it is averaged into cost", () => {
  const fx = [{ base: "EUR", quote: "USD", rate: "1.10", as_of: "2026-01-01T00:00:00Z" }];
  it("converts at the organisation's rate", () => {
    expect(convertCostMinor(1000, "EUR", "USD", fx)).toBe(1100);
    expect(convertCostMinor(1100, "USD", "EUR", fx)).toBe(1000);
    expect(convertCostMinor(1000, "USD", "USD", fx)).toBe(1000);
  });
  it("tax out first, then converted", () => {
    // EUR 12.00 gross at 20% = 10.00 net = USD 11.00
    expect(productUnitCost({ qty: 1, unit_minor: 1200, tax_rate_id: "vat" }, "EUR", "USD", { inclusive: true, rates: vat20, fx })).toBe(1100);
  });
  it("stops with a clear message when there is no rate, instead of using the foreign price as is", () => {
    expect(() => convertCostMinor(1000, "GBP", "USD", fx)).toThrow(MissingExchangeRateError);
    expect(() => convertCostMinor(1000, "GBP", "USD", fx)).toThrow(/exchange rate from GBP to USD/);
  });
  it("respects currencies with different minor units", () => {
    // JPY has no minor unit: 1000 yen at 0.0067 USD per yen = 6.70 USD = 670 cents.
    expect(convertCostMinor(1000, "JPY", "USD", [{ base: "JPY", quote: "USD", rate: "0.0067" }])).toBe(670);
  });
});

describe("supplier returns", () => {
  const po = [
    { description: "Widget", qty: 10, unit_minor: 200, tax_rate_bp: 1000, product_id: "w" },
    { description: "Gadget", qty: 4, unit_minor: 500, tax_rate_bp: 0, product_id: "g" },
  ];
  const progress = debitNoteProgress(new Map([["w", 10], ["g", 4]]), new Map([["w", 6], ["g", 4]]), [[{ product_id: "w", qty: 2 }]]);
  it("can send back what was received less what already went", () => {
    expect(progress.find((p) => p.product_id === "w")).toMatchObject({ received: 6, returned: 2, returnable: 4 });
    expect(progress.find((p) => p.product_id === "g")?.returnable).toBe(4);
  });
  it("prices come from the purchase order, never from the caller", () => {
    const r = planDebitNoteLines([{ product_id: "w", qty: 3 }], po, progress);
    expect(r).toMatchObject({ ok: true, lines: [{ product_id: "w", qty: 3, unit_minor: 200, tax_rate_bp: 1000, description: "Widget" }] });
  });
  it("refuses more than can still go back, a product that is not on the order, or a higher credit than the order price", () => {
    expect(planDebitNoteLines([{ product_id: "w", qty: 5 }], po, progress)).toMatchObject({ ok: false });
    expect(planDebitNoteLines([{ product_id: "w", qty: 3 }, { product_id: "w", qty: 2 }], po, progress)).toMatchObject({ ok: false });
    expect(planDebitNoteLines([{ product_id: "x", qty: 1 }], po, progress)).toMatchObject({ ok: false });
    expect(planDebitNoteLines([{ product_id: "w", qty: 1, unit_minor: 201 }], po, progress)).toMatchObject({ ok: false });
    expect(planDebitNoteLines([{ product_id: "w", qty: 1, unit_minor: 150 }], po, progress)).toMatchObject({ ok: true });
  });
});

describe("debit note ledger entry", () => {
  const dn = { id: "d1", number: "DN-000001", currency: "EUR", subtotal_minor: 1000, tax_minor: 200, total_minor: 1200 };
  it("balances: payable down by the credit, inventory adjustment and input tax up", () => {
    const e = debitNoteEntry(dn, 1000, "2026-12-21");
    expect(e).not.toBeNull();
    expect(sumDebit(e!.lines)).toBe(1200);
    expect(sumCredit(e!.lines)).toBe(1200);
    expect(e!.lines.find((l) => l.account === "ap")?.debit).toBe(1200);
    expect(e!.lines.find((l) => l.account === "inventory_adjustment")?.credit).toBe(1000);
    expect(e!.lines.find((l) => l.account === "tax_receivable")?.credit).toBe(200);
    expect(e!.source_event_id).toBe("issue");
  });
  it("lines that are not stock credit purchases, and the split always adds up to the subtotal", () => {
    const e = debitNoteEntry(dn, 400, "2026-12-21")!;
    expect(e.lines.find((l) => l.account === "inventory_adjustment")?.credit).toBe(400);
    expect(e.lines.find((l) => l.account === "purchases")?.credit).toBe(600);
    expect(sumCredit(e.lines)).toBe(sumDebit(e.lines));
    // A stocked value above the subtotal (rounding) is clamped, not allowed to unbalance the entry.
    const over = debitNoteEntry(dn, 5000, "2026-12-21")!;
    expect(sumCredit(over.lines)).toBe(sumDebit(over.lines));
  });
  it("nothing to post for a zero note", () => {
    expect(debitNoteEntry({ ...dn, subtotal_minor: 0, tax_minor: 0, total_minor: 0 }, 0, "2026-12-21")).toBeNull();
  });
});

describe("bill status with a debit note applied", () => {
  it("credit counts towards settling the bill", () => {
    expect(deriveBillStatus({ status: "open", total_minor: 1000, paid_minor: 0, credited_minor: 0 })).toBe("open");
    expect(deriveBillStatus({ status: "open", total_minor: 1000, paid_minor: 0, credited_minor: 300 })).toBe("partially_paid");
    expect(deriveBillStatus({ status: "open", total_minor: 1000, paid_minor: 700, credited_minor: 300 })).toBe("paid");
    expect(deriveBillStatus({ status: "open", total_minor: 1000, paid_minor: 1000 })).toBe("paid");
  });
});
