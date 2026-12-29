import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn() }));
vi.mock("@/lib/dsql", () => ({ query: db.query, queryOne: db.queryOne }));

import { buildLabelsPdf, createProductCode, fitProblem, labelPrice, labelsFor, newCode, SHEETS } from "../labels";
import { labelCode, stockCopies } from "../labels.shared";

const show = { name: true, price: true, sku: true };
const item = (over = {}) => ({ name: "Mug (blue)", code: "MUG-1", sku: "MUG-1", price_minor: 1250, currency: "USD", qty: 1, ...over });
const text = (b: { bytes: Uint8Array }) => Buffer.from(b.bytes).toString("latin1");
const pages = (b: { bytes: Uint8Array }) => Number(/\/Count (\d+)/.exec(text(b))![1]);
const row = (id: string, over = {}) => ({ id, name: id, sku: null, barcode: `B-${id}`, unit_price_minor: "500", currency: "USD", options: null, kind: "product", active: true, ...over });

beforeEach(() => {
  db.query.mockReset();
  db.queryOne.mockReset();
});

describe("the label sheet", () => {
  it("fills a sheet before starting the next", () => {
    expect(pages(buildLabelsPdf([item({ qty: 65 })], "a4-65", show))).toBe(1);
    expect(pages(buildLabelsPdf([item({ qty: 60 }), item({ qty: 6 })], "a4-65", show))).toBe(2);
    expect(pages(buildLabelsPdf([item({ qty: 3 })], "roll-50x25", show))).toBe(3);
  });
  it("keeps every label on its page", () => {
    for (const s of Object.values(SHEETS)) {
      expect(s.left + (s.cols - 1) * s.pitch[0] + s.label[0]).toBeLessThanOrEqual(s.page[0] + 0.01);
      expect(s.top + (s.rows - 1) * s.pitch[1] + s.label[1]).toBeLessThanOrEqual(s.page[1] + 0.01);
    }
  });
  it("prints the name, price and code, and leaves out what is unticked", () => {
    const all = text(buildLabelsPdf([item({ sku: "OTHER" })], "roll-50x25", show));
    for (const s of ["(Mug \\(blue\\))", "($12.50)", "(MUG-1)", "(OTHER)"]) expect(all).toContain(s);
    const bare = text(buildLabelsPdf([item({ sku: "OTHER" })], "roll-50x25", { name: false, price: false, sku: false }));
    for (const s of ["(Mug", "$12.50", "OTHER"]) expect(bare).not.toContain(s);
    expect(bare).toContain("(MUG-1)");
  });
  it("shows the currency code where the font has no sign for it", () => {
    expect(labelPrice(1250, "EUR")).toBe("€12.50");
    expect(labelPrice(1250, "INR")).toBe("12.50 INR");
  });
  it("refuses a name the fonts cannot print instead of printing question marks", () => {
    expect(() => buildLabelsPdf([item({ name: "मग" })], "roll-50x25", show)).toThrow(/Untick Name/);
    expect(pages(buildLabelsPdf([item({ name: "मग" })], "roll-50x25", { ...show, name: false }))).toBe(1);
    expect(pages(buildLabelsPdf([item({ name: "Café mug?" })], "roll-50x25", show))).toBe(1);
  });
  it("stops at 500 labels", () => {
    expect(pages(buildLabelsPdf([item({ qty: 500 })], "letter-30", show))).toBe(17);
    expect(() => buildLabelsPdf([item({ qty: 501 })], "letter-30", show)).toThrow(/at most 500/);
    expect(() => buildLabelsPdf([], "letter-30", show)).toThrow(/at least one/);
  });
  it("refuses a code too long to scan at that size, and allows it on a wider label", () => {
    expect(fitProblem("A".repeat(18), "a4-65")).toMatch(/too long to scan/);
    expect(fitProblem("A".repeat(18), "letter-30")).toBeNull();
    expect(fitProblem("4006381333931", "a4-65")).toBeNull();
    expect(() => buildLabelsPdf([item({ code: "日本" })], "a4-65", show)).toThrow(/“Mug \(blue\)” has a code with letters/);
  });
});

describe("which products", () => {
  it("uses the barcode, then the SKU, as the till does", () => {
    expect(labelCode({ barcode: " 12 ", sku: "S" })).toBe("12");
    expect(labelCode({ barcode: "", sku: "S" })).toBe("S");
    expect(labelCode({})).toBe("");
    expect([stockCopies({ track_stock: true, stock_on_hand: 7 }), stockCopies({ track_stock: true, stock_on_hand: -1 }), stockCopies({ track_stock: false, stock_on_hand: 7 })]).toEqual([7, 0, 0]);
  });
  it("looks only in the workspace and sends products with options to their options", async () => {
    db.query.mockResolvedValue([row("tee", { options: "[]" })]);
    await expect(labelsFor("org1", [{ id: "tee", qty: 1 }], "a4-65", show)).rejects.toThrow(/comes in options/);
    expect(db.query.mock.calls[0][0]).toMatch(/user_id = \$1/);
    expect(db.query.mock.calls[0][1][0]).toBe("org1");
    db.query.mockResolvedValue([]);
    await expect(labelsFor("org1", [{ id: "x", qty: 1 }], "a4-65", show)).rejects.toMatchObject({ status: 404 });
  });
  it("refuses a SKU that is another product's barcode", async () => {
    db.query.mockResolvedValueOnce([row("a", { barcode: null, sku: "77" })]).mockResolvedValueOnce([{ id: "b", name: "Lamp", barcode: "77" }]);
    await expect(labelsFor("org1", [{ id: "a", qty: 1 }], "a4-65", show)).rejects.toThrow(/also the barcode of “Lamp”/);
  });
});

describe("a new code", () => {
  it("is short and scans on the smallest label", () => {
    expect(newCode()).toMatch(/^K[2-9A-HJ-NP-Z]{7}$/);
    expect(fitProblem(newCode(), "a4-65")).toBeNull();
  });
  it("checks barcodes and SKUs, and tries again when taken", async () => {
    db.query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ barcode: "K2" }]);
    db.queryOne.mockResolvedValue({ barcode: null, sku: null, options: null });
    const codes = ["K1", "K2"];
    expect(await createProductCode("org1", "p1", () => codes.shift()!)).toBe("K2");
    const sql = String(db.query.mock.calls[0][0]);
    expect(sql).toMatch(/x\.barcode = \$3 OR x\.sku = \$3/);
    expect(sql).toMatch(/COALESCE\(barcode, ''\) = '' AND COALESCE\(sku, ''\) = ''/);
  });
  it("never replaces a code that is there", async () => {
    db.query.mockResolvedValue([]);
    db.queryOne.mockResolvedValue({ barcode: "OLD", sku: null, options: null });
    await expect(createProductCode("org1", "p1")).rejects.toThrow(/already has a code/);
    expect(db.query).toHaveBeenCalledTimes(1);
  });
});
