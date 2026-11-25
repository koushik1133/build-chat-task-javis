import { describe, expect, it } from "vitest";
import { defaultChart } from "../chart";
import { assertBalanced, depreciationEntry, donationEntry, donationRefundEntry, posRefundEntry, posSaleEntry, refundEntry, stockEntry } from "../rules";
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
    expect(net(e, "bank")).toBe(1000);
    expect(net(e, "clearing")).toBe(678);
    expect(net(e, "gift_card_liability")).toBe(500);
    expect(net(e, "revenue")).toBe(-1800);
    expect(net(e, "tax_payable")).toBe(-180);
    expect(net(e, "other_income")).toBe(-200);
    expect(net(e, "rounding")).toBe(2);
  });

  it("POS sale paid with nothing posts nothing; a refund mirrors its tenders", () => {
    expect(posSaleEntry({ id: "s", number: null, date: "2026-03-01", currency: "USD", tax_minor: 0, tip_minor: 0, rounding_minor: 0, total_minor: 0, breakdown: [], tenders: [] })).toBeNull();
    const r = posRefundEntry({ id: "r", sale_number: "POS-1", date: "2026-03-02", currency: "USD", amount_minor: 990, tax_minor: 90, tenders: [{ method: "cash", amount_minor: 490 }, { method: "store_credit", amount_minor: 500 }] });
    expect(net(r, "discounts")).toBe(900);
    expect(net(r, "tax_payable")).toBe(90);
    expect(net(r, "bank")).toBe(-490);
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
