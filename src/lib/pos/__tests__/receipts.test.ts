import { describe, expect, it } from "vitest";
import { receiptLines, receiptText, renderReceiptPdf, RECEIPT_WIDTH } from "../receipts";
import type { SaleDTO } from "../sales";

const sale: SaleDTO = {
  id: "s1", register_id: "r1", session_id: "x", number: "POS-000007", order_id: "o1", contact_id: null, staff_id: null, status: "completed",
  items: [{ product_id: "p", name: "Flat white", qty: 2, unit_minor: 450, list_unit_minor: 450, overridden: false, gross_minor: 900, line_discount_minor: 0, cart_discount_minor: 0, extra_discount_minor: 0, net_minor: 818, tax_minor: 82, total_minor: 900, tax_rate_bp: 1000, tax_rate_id: null, tax_rate_ids: null, note: null, stock_consumed: 2, location_id: null, refunded_qty: 0 }],
  discounts: null, tax_breakdown: [{ rate_id: null, name: "VAT", rate_bp: 1000, compound: false, taxable_minor: 818, tax_minor: 82 }],
  subtotal_minor: 900, discount_minor: 0, tax_minor: 82, tip_minor: 0, rounding_minor: 0, total_minor: 900, refunded_minor: 0, change_minor: 100, currency: "GBP", client_uuid: "u", note: null,
  created_at: "2026-01-01T10:00:00.000Z", completed_at: "2026-01-01T10:00:00.000Z", voided_at: null,
  payments: [{ id: "p1", method: "cash", amount_minor: 900, tendered_minor: 1000, change_minor: 100, refunded_minor: 0, provider: null, provider_ref: null, status: "succeeded", created_at: "" }], refunds: [],
};

describe("receipts", () => {
  it("lists items, tax by rate, tenders and change", () => {
    const text = receiptText(receiptLines(sale, { business: "Bean There", register: { name: "Front", receipt_header: "1 High St", receipt_footer: "No refunds after 30 days" } }));
    expect(text).toContain("Bean There");
    expect(text).toContain("Receipt POS-000007");
    expect(text).toContain("2 x £4.50");
    expect(text).toMatch(/VAT 10%\s+£0\.82/);
    expect(text).toMatch(/Cash\s+£10\.00/);
    expect(text).toMatch(/Change\s+£1\.00/);
    expect(text).toContain("No refunds after 30 days");
  });
  it("renders an 80 mm PDF", () => {
    const bytes = renderReceiptPdf(receiptLines(sale, { business: "Bean There", register: null }), "Receipt");
    const head = Buffer.from(bytes).toString("latin1");
    expect(head.startsWith("%PDF-")).toBe(true);
    expect(head).toContain(`/MediaBox [0 0 ${RECEIPT_WIDTH}`);
  });
});
