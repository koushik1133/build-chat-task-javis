import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ProductSalesRow } from "@/lib/inventory/product-sales-pure";
import { labelChoices, LabelRow, type LabelProduct } from "../labels-dialog";
import { NotMoving, SalesTable, SalesTotals, sortRows } from "../product-sales-tab";

const row = (name: string, over: Partial<ProductSalesRow> = {}): ProductSalesRow => ({ product_id: name, name, sku: null, kind: "product", currency: "USD", units: 1, net_minor: 100, profit_minor: 50, units_per_day: 1, available: 3, days_left: 3, ...over });
const item = (over: Partial<LabelProduct> = {}): LabelProduct => ({ id: "p", name: "Mug", sku: null, barcode: null, kind: "product", unit_price_minor: 500, currency: "USD", track_stock: true, stock_on_hand: 4, active: true, ...over });
const label = (p: LabelProduct, canEdit: boolean) => renderToStaticMarkup(createElement(LabelRow, { p, qty: 0, canEdit, busy: false, onQty: () => {}, onCode: () => {} }));

describe("sales by product", () => {
  it("sorts both ways and keeps rows without a figure last", () => {
    const rows = [row("a", { profit_minor: null }), row("b", { profit_minor: 5 }), row("c", { profit_minor: 9 })];
    expect(sortRows(rows, "profit_minor", true, "").map((r) => r.name)).toEqual(["c", "b", "a"]);
    expect(sortRows(rows, "profit_minor", false, "").map((r) => r.name)).toEqual(["b", "c", "a"]);
    expect(sortRows([row("Mug"), row("Cup", { sku: "MUG-2" }), row("Pen")], "name", false, "mug").map((r) => r.name)).toEqual(["Cup", "Mug"]);
  });
  it("shows a dash for profit without a cost and marks the sorted column", () => {
    const html = renderToStaticMarkup(createElement(SalesTable, { rows: [row("Mug", { profit_minor: null })], sort: "units", desc: true, onSort: () => {} }));
    expect(html).toContain("No cost set in this currency");
    expect(html).toContain('aria-sort="descending"');
    expect(html).toContain("about 3 days left");
  });
  it("names refunds and stock that is not moving", () => {
    expect(renderToStaticMarkup(createElement(SalesTotals, { totals: [{ currency: "USD", net_minor: 1, profit_minor: null, profit_partial: true, other_minor: 0, refunds_minor: 300 }] }))).toContain("not taken off above: $3.00");
    expect(renderToStaticMarkup(createElement(NotMoving, { rows: [{ product_id: "a", name: "Old", sku: null, on_hand: 2, currency: "USD", tied_up_minor: null }], tied: [] }))).toContain("no cost set");
  });
});

describe("labels", () => {
  it("offers options instead of their product, and no services or items off sale", () => {
    const tee = item({ id: "tee", options: [{}], variants: [item({ id: "s" }), item({ id: "m", active: false })] });
    expect(labelChoices([tee, item({ id: "svc", kind: "service" }), item({ id: "off", active: false }), item({ id: "p" })]).map((p) => p.id)).toEqual(["s", "p"]);
  });
  it("lets people who can only view print, but not create a code", () => {
    expect(label(item({ sku: "M1" }), false)).toContain("Labels for Mug");
    expect(label(item(), true)).toContain("Create a code");
    expect(label(item(), false)).not.toContain("Create a code");
    expect(label(item({ barcode: "é" }), true)).toContain("plain letters");
  });
});
