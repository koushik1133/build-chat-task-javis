import { describe, expect, it } from "vitest";
import { checkCopiedLines, copyDoc, linkedProductIds, newDocRequest, priceChanges, withCurrentPrices, type CopyLine, type CopyProduct, type CopySource } from "../copy-doc";

const line = (over: Partial<CopyLine> = {}): CopyLine => ({ description: "Paint a room", qty: 2, unit_minor: 5000, tax_rate_bp: 0, ...over });
const source = (over: Partial<CopySource> = {}) => ({ number: "Q-000012", contact_id: "c1", contact_name: "Ada", contact_email: "ada@x.test", currency: "USD", items: [line()], notes: "Two coats", ...over });
const product = (over: Partial<CopyProduct> = {}): CopyProduct => ({ id: "p1", name: "Paint", unit_price_minor: 6000, currency: "USD", active: true, ...over });

describe("copying a quote or invoice", () => {
  it("takes the customer, currency, lines and notes, with every tax field, and nothing that ties it to the original", () => {
    const full = line({ tax_rate_id: "r1", tax_rate_ids: ["r1", "r2"], product_id: "p1", hsn_sac: "9954" });
    const doc = { ...source({ items: [full], terms_text: "Half up front" }), id: "q1", status: "declined", valid_until: "2026-01-01", paid_minor: 500, quote_id: "q0", schedule_id: "s1" };
    const before = structuredClone(doc);
    const copy = copyDoc(doc);
    expect(copy).toEqual({ from: "Q-000012", customer: { id: "c1", full_name: "Ada", email: "ada@x.test" }, currency: "USD", items: [full], notes: "Two coats", terms_text: "Half up front", remarks: [] });
    // Changing the copy never reaches the original.
    copy.items[0].description = "Changed";
    copy.items[0].tax_rate_ids?.push("r3");
    expect(doc).toEqual(before);
  });

  it("leaves out deposits, levies and discounts, and names them", () => {
    const copy = copyDoc(source({ items: [line(), line({ description: "Damage deposit", ledger: "deposit" }), line({ description: "Visitor levy", ledger: "levy" }), line({ description: "Discount (SPRING)", qty: 1, unit_minor: -1000 })] }));
    expect(copy.items.map((it) => it.description)).toEqual(["Paint a room"]);
    expect(copy.remarks[0]).toContain("“Damage deposit” and “Visitor levy”");
    expect(copy.remarks[1]).toMatch(/“Discount \(SPRING\)” \(.*10\.00\)/);
  });

  it("points out work that was already billed, and a customer who is gone", () => {
    const copy = copyDoc(source({ contact_name: null, items: [line({ description: "Time · Call (2026-02-03) · 1 h @ 120.00 USD/h" })] }));
    expect(copy.customer).toBeNull();
    expect(copy.items).toHaveLength(1);
    expect(copy.remarks.join(" ")).toMatch(/already billed.*no longer in your contacts/);
  });

  it("creates a new document: a POST without an id, a number or a date nobody typed", () => {
    const copy = copyDoc({ ...source({ terms_text: "Half up front" }) });
    const input = { contactId: copy.customer?.id ?? null, currency: copy.currency, items: copy.items, notes: copy.notes, date: "", terms: "", termsText: copy.terms_text };
    expect(newDocRequest("quote", input)).toEqual({ path: "/api/quotes", method: "POST", body: { contact_id: "c1", currency: "USD", items: [line()], notes: "Two coats", terms_text: "Half up front" } });
    expect(newDocRequest("invoice", input)).toEqual({ path: "/api/invoices", method: "POST", body: { contact_id: "c1", currency: "USD", items: [line()], notes: "Two coats" } });
    const dated = newDocRequest("invoice", { ...input, date: "2026-05-01", terms: "0" }).body;
    expect(dated.terms_days).toBe(0);
    expect(dated.due_at).toBe(new Date("2026-05-01T23:59:59").toISOString());
  });
});

describe("checking a copy against today", () => {
  const rates = [{ id: "r1", name: "VAT 20%", active: true }, { id: "old", name: "VAT 17%", active: false }];

  it("keeps lines whose rate and product are still in use exactly as they were", () => {
    const items = [line({ tax_rate_id: "r1", product_id: "p1" }), line()];
    const out = checkCopiedLines(items, { rates, products: new Map([["p1", product()]]) });
    expect(out).toEqual({ items, remarks: [] });
  });

  it("takes off a tax rate that is no longer in use and says so", () => {
    const out = checkCopiedLines([line({ tax_rate_id: "old", tax_rate_bp: 1700 }), line({ description: "Both", tax_rate_ids: ["old", "r1"] })], { rates, products: new Map() });
    expect(out.items[0]).toMatchObject({ tax_rate_id: null, tax_rate_bp: 0 });
    expect(out.items[1]).toMatchObject({ tax_rate_id: "r1" });
    expect(out.items[1].tax_rate_ids).toBeUndefined();
    expect(out.remarks).toEqual(["The tax rate “VAT 17%” is no longer in use, so it was taken off “Paint a room” and “Both”. Check the tax on those lines."]);
  });

  it("keeps a line's own percentage when its rate is not on record at all: that is what the original charged", () => {
    const out = checkCopiedLines([line({ tax_rate_id: "ghost", tax_rate_bp: 1000 })], { rates, products: new Map() });
    expect(out.items[0]).toMatchObject({ tax_rate_id: null, tax_rate_bp: 1000 });
    expect(out.remarks).toHaveLength(1);
  });

  it("unlinks a deleted product, flags one that is switched off, and admits what it could not check", () => {
    const items = [line({ product_id: "gone" }), line({ description: "Old brush", product_id: "p2" }), line({ product_id: "unread" })];
    const out = checkCopiedLines(items, { rates: null, products: new Map([["gone", null], ["p2", product({ id: "p2", name: "Brush", active: false })]]) });
    expect(linkedProductIds(out.items)).toEqual(["p2", "unread"]);
    expect(out.remarks.join(" ")).toMatch(/No longer in your price list: “Paint a room”.*Switched off in your price list: “Brush”.*could not all be checked/);
  });

  it("offers today's price only where it differs, in the same currency, for a product still on sale", () => {
    const products = new Map<string, CopyProduct | null>([
      ["p1", product()],
      ["same", product({ id: "same", unit_price_minor: 5000 })],
      ["eur", product({ id: "eur", currency: "EUR" })],
      ["off", product({ id: "off", active: false })],
      ["free", product({ id: "free", unit_price_minor: 0 })],
      ["gone", null],
    ]);
    const items = [...products.keys()].map((product_id) => line({ product_id })).concat(line());
    expect(priceChanges(items, products, "usd")).toEqual([{ product_id: "p1", name: "Paint a room", from_minor: 5000, to_minor: 6000 }]);
    const updated = withCurrentPrices(items, products, "USD");
    expect(updated.map((it) => it.unit_minor)).toEqual([6000, 5000, 5000, 5000, 5000, 5000, 5000]);
    expect(items[0].unit_minor).toBe(5000);
    expect(priceChanges(updated, products, "USD")).toEqual([]);
  });
});
