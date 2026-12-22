import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
vi.mock("@/lib/dsql", () => ({ query: (...a: unknown[]) => query(...a), queryOne: vi.fn(), withRetry: (fn: () => unknown) => fn() }));
vi.mock("@/lib/table-exists", () => ({ tableExists: async () => true }));
vi.mock("@/lib/money/workspace-currency", () => ({ getWorkspaceCurrency: async () => "GBP" }));
vi.mock("@/lib/llm", () => ({ isLlmConfigured: () => false, complete: vi.fn() }));

import { heuristicMapping } from "@/lib/import/mapping";
import { runImport } from "@/lib/import/run";
import { IMPORT_TARGETS, joinName, productPlan, type ImportTarget, type NormalisedRow } from "@/lib/import/targets";
import { OPENING_STOCK_NOTE } from "@/lib/ledger/rules";

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue([]);
});

/** The real contacts target, with its database reads and writes replaced so a run can be inspected. */
function contactsTarget(saved: NormalisedRow[], existing: string[] = []): ImportTarget {
  return { ...IMPORT_TARGETS.crm_contacts, existingKeys: async () => new Set(existing), insert: async (_d, rows) => void saved.push(...rows) };
}

const SQUARE = ["First Name", "Last Name", "Email Address", "Phone Number", "Company Name", "Total Spend", "Memo"];

describe("contacts: names, memo and lifecycle", () => {
  it("maps first and last name columns and memo to notes", () => {
    const { mapping } = heuristicMapping(SQUARE, [["Ana", "Diaz", "ana@x.io", "+44 7700 900123", "Diaz Ltd", "120.00", "Likes oat milk"]], IMPORT_TARGETS.crm_contacts);
    expect(mapping.first_name).toBe("First Name");
    expect(mapping.last_name).toBe("Last Name");
    expect(mapping.full_name).toBeNull();
    expect(mapping.notes).toBe("Memo");
    expect(mapping.email).toBe("Email Address");
    expect(mapping.company).toBe("Company Name");
  });

  it("a nickname column never replaces the joined first and last name", () => {
    const { mapping } = heuristicMapping(["First Name", "Last Name", "Nickname", "Email"], [["Ana", "Diaz", "Annie", "ana@x.io"]], IMPORT_TARGETS.crm_contacts);
    expect(mapping.full_name).toBeNull();
    expect(mapping.first_name).toBe("First Name");
  });

  it("joins first and last name; a full name column still wins", () => {
    expect(joinName(null, "Ada", "Lovelace")).toBe("Ada Lovelace");
    expect(joinName(null, "Cher", null)).toBe("Cher");
    expect(joinName(null, null, "Lovelace")).toBe("Lovelace");
    expect(joinName("Ada King", "Ada", "Lovelace")).toBe("Ada King");
    expect(joinName(null, null, null)).toBeNull();
  });

  it("saves the joined name, the memo as notes and the chosen stage", async () => {
    const saved: NormalisedRow[] = [];
    const mapping = { first_name: "First Name", last_name: "Last Name", email: "Email Address", notes: "Memo" };
    const res = await runImport("org", contactsTarget(saved), SQUARE, [["Ana", "Diaz", "ana@x.io", "", "", "", "Likes oat milk"], ["Ben", "", "ben@x.io", "", "", "", ""]], mapping, { recordJob: false, defaults: { lifecycle: "customer" } });
    expect(res.inserted).toBe(2);
    expect(saved.map((r) => r.full_name)).toEqual(["Ana Diaz", "Ben"]);
    expect(saved[0].notes).toBe("Likes oat milk");
    expect(saved.every((r) => r.lifecycle === "customer")).toBe(true);
  });

  it("a stage in the file beats the default, and unknown defaults are ignored", async () => {
    const saved: NormalisedRow[] = [];
    const headers = ["Name", "Stage"];
    await runImport("org", contactsTarget(saved), headers, [["Ana", "prospect"], ["Ben", ""]], { full_name: "Name", lifecycle: "Stage" }, { recordJob: false, defaults: { lifecycle: "customer", full_name: "Hacker", nonsense: "x" } });
    expect(saved.map((r) => [r.full_name, r.lifecycle])).toEqual([["Ana", "prospect"], ["Ben", "customer"]]);
    saved.length = 0;
    await runImport("org", contactsTarget(saved), ["Name"], [["Cy"]], { full_name: "Name" }, { recordJob: false, defaults: { lifecycle: "emperor" } });
    expect(saved[0].lifecycle ?? null).toBeNull(); // not an allowed stage: ignored, the insert falls back to its own default
  });

  it("needs a name from somewhere", async () => {
    const none = await runImport("org", contactsTarget([]), ["Email"], [["a@x.io"]], { email: "Email" }, { recordJob: false });
    expect(none.inserted).toBe(0);
    expect(none.errors[0].message).toMatch(/Name/);
    const blank = await runImport("org", contactsTarget([]), ["First", "Last"], [["", ""]], { first_name: "First", last_name: "Last" }, { recordJob: false });
    expect(blank.skipped).toBe(1);
    expect(blank.errors[0]).toMatchObject({ row: 1, message: "Name is required." });
  });

  it("the real insert defaults to a lead only when nobody said otherwise", async () => {
    await IMPORT_TARGETS.crm_contacts.insert("org", [{ full_name: "Ana", lifecycle: null }]);
    const params = query.mock.calls[0][1] as unknown[];
    expect(params).toContain("lead");
  });
});

describe("dry run preview", () => {
  it("shows the first rows as they will be saved, with the problems of each", async () => {
    const headers = ["First Name", "Last Name", "Email"];
    const res = await runImport("org", contactsTarget([], ["dup@x.io"]), headers, [["Ana", "Diaz", "ana@x.io"], ["Ben", "Kay", "not-an-email"], ["Cy", "Lee", "dup@x.io"]], { first_name: "First Name", last_name: "Last Name", email: "Email" }, { recordJob: false, dryRun: true, defaults: { lifecycle: "customer" }, previewRows: 5 });
    expect(res.dryRun).toBe(true);
    expect(res.preview).toHaveLength(3);
    expect(res.preview![0]).toMatchObject({ row: 1, status: "ok", problems: [] });
    expect(res.preview![0].values["Full name"]).toBe("Ana Diaz");
    expect(res.preview![0].values["Lifecycle stage"]).toBe("customer");
    expect(res.preview![1].problems[0]).toMatch(/not an email/);
    expect(res.preview![2]).toMatchObject({ status: "skipped" });
    expect(res.preview![2].problems[0]).toMatch(/Duplicate/);
    expect(res.inserted).toBe(2); // "would import": the bad email is only cleared, the row still saves
  });

  it("a real import carries no preview", async () => {
    const res = await runImport("org", contactsTarget([]), ["Name"], [["Ana"]], { full_name: "Name" }, { recordJob: false });
    expect(res.preview).toBeUndefined();
  });
});

describe("products: cost, price and stock", () => {
  const headers = ["Item", "SKU", "Selling Price", "Unit Cost", "Qty"];
  it("maps cost to cost and price to selling price", () => {
    const { mapping } = heuristicMapping(headers, [["Mug", "MUG-1", "9.50", "3.20", "12"]], IMPORT_TARGETS.products);
    expect(mapping.unit_price_minor).toBe("Selling Price");
    expect(mapping.cost_minor).toBe("Unit Cost");
    expect(mapping.stock_on_hand).toBe("Qty");
    const lone = heuristicMapping(["Name", "Cost"], [["Mug", "3.20"]], IMPORT_TARGETS.products).mapping;
    expect(lone.cost_minor).toBe("Cost");
    expect(lone.unit_price_minor).toBeNull();
  });

  it("a quantity turns stock tracking on; no quantity leaves it off; services never track", () => {
    expect(productPlan({ name: "Mug", stock_on_hand: 12 }, "GBP")).toMatchObject({ track: true, qty: 12 });
    expect(productPlan({ name: "Mug", stock_on_hand: 0 }, "GBP")).toMatchObject({ track: true, qty: 0 });
    expect(productPlan({ name: "Mug", stock_on_hand: null }, "GBP")).toMatchObject({ track: false, qty: 0 });
    expect(productPlan({ name: "Haircut", kind: "service", stock_on_hand: 5 }, "GBP")).toMatchObject({ track: false, qty: 0 });
    expect(productPlan({ name: "Mug", stock_on_hand: -3, unit_price_minor: -5 }, "GBP")).toMatchObject({ qty: 0, price: 0 });
    expect(productPlan({ name: "Mug" }, "GBP").currency).toBe("GBP");
  });

  it("writes tracked products and an opening stock movement for each one that has stock", async () => {
    await IMPORT_TARGETS.products.insert("org", [
      { name: "Mug", sku: "MUG-1", unit_price_minor: 950, cost_minor: 320, stock_on_hand: 12, reorder_point: 4 },
      { name: "Empty shelf", sku: "E-1", stock_on_hand: 0 },
      { name: "Haircut", kind: "service", unit_price_minor: 3000 },
    ]);
    const [productSql, productParams] = query.mock.calls[0] as [string, unknown[]];
    expect(productSql).toMatch(/INSERT INTO products \(id,user_id,sku,name,kind,unit_price_minor,cost_minor,currency,track_stock,stock_on_hand,reorder_point,barcode,pos_category\)/);
    // Row 1: price 950, cost 320, tracked, 12 on hand, reorder 4.
    expect(productParams.slice(2, 11)).toEqual(["MUG-1", "Mug", "product", 950, 320, "GBP", true, 12, 4]);
    expect(productParams.slice(15, 24)).toEqual(["E-1", "Empty shelf", "product", 0, 0, "GBP", true, 0, 0]);
    expect(productParams.slice(28, 37)).toEqual([null, "Haircut", "service", 3000, 0, "GBP", false, 0, 0]);

    const [moveSql, moveParams] = query.mock.calls[1] as [string, unknown[]];
    expect(moveSql).toMatch(/INSERT INTO stock_movements/);
    // Only the product with stock gets a movement, and it points at that product's id.
    expect(moveParams).toHaveLength(8);
    expect(moveParams.slice(1, 8)).toEqual(["org", productParams[0], "receive", 12, "manual", null, OPENING_STOCK_NOTE]);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("an import without quantities writes no movements", async () => {
    await IMPORT_TARGETS.products.insert("org", [{ name: "Mug", unit_price_minor: 100 }]);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("if the opening stock cannot be written, the products just written are removed so a retry cannot duplicate them", async () => {
    query.mockImplementation(async (sql: string) => {
      if (/INSERT INTO stock_movements/.test(sql)) throw new Error("stock table unavailable");
      return [];
    });
    await expect(IMPORT_TARGETS.products.insert("org", [{ name: "Mug", sku: "MUG-1", stock_on_hand: 12 }, { name: "Cup", sku: "CUP-1", stock_on_hand: 3 }])).rejects.toThrow(/stock table/);
    const del = query.mock.calls.find((c) => /DELETE FROM products/.test(String(c[0])));
    expect(del).toBeDefined();
    const productInsert = query.mock.calls[0] as [string, unknown[]];
    const insertedIds = [productInsert[1][0], productInsert[1][13]];
    expect((del as [string, unknown[]])[1]).toEqual(["org", insertedIds]);
  });

  it("a whole import survives that failure with each product saved once, not twice", async () => {
    const products: string[] = [];
    let movementFailures = 1;
    query.mockImplementation(async (sql: string, params: unknown[]) => {
      if (/INSERT INTO products/.test(sql)) for (let i = 0; i < params.length; i += 13) products.push(String(params[i]));
      if (/DELETE FROM products/.test(sql)) {
        const gone = new Set(params[1] as string[]);
        for (let i = products.length - 1; i >= 0; i--) if (gone.has(products[i])) products.splice(i, 1);
      }
      if (/INSERT INTO stock_movements/.test(sql) && movementFailures-- > 0) throw new Error("blip");
      return [];
    });
    const target = { ...IMPORT_TARGETS.products, existingKeys: async () => new Set<string>() };
    const res = await runImport("org", target, ["Name", "SKU", "Stock"], [["Mug", "M1", "5"], ["Cup", "C1", "2"]], { name: "Name", sku: "SKU", stock_on_hand: "Stock" }, { recordJob: false });
    expect(res.inserted).toBe(2);
    expect(products).toHaveLength(2);
  });

  it("brings in the barcode and the till category, so the scanner works the same day", async () => {
    const { mapping } = heuristicMapping(["Name", "Barcode", "Category"], [["Mug", "5000000000017", "Home"]], IMPORT_TARGETS.products);
    expect(mapping).toMatchObject({ barcode: "Barcode", pos_category: "Category" });
    expect(productPlan({ name: "Mug", barcode: " 5000000000017 ", pos_category: "Home" }, "GBP")).toMatchObject({ barcode: "5000000000017", category: "Home" });
    expect(productPlan({ name: "Mug" }, "GBP")).toMatchObject({ barcode: null, category: null });
  });

  it("refuses a barcode that is already on a product, or on two rows of the file, before writing anything", async () => {
    query.mockImplementation(async (sql: string) => (/SELECT barcode, name FROM products/.test(sql) ? [{ barcode: "111", name: "Old mug" }] : []));
    await expect(IMPORT_TARGETS.products.insert("org", [{ name: "Mug", barcode: "111" }])).rejects.toThrow(/already on "Old mug"/);
    query.mockImplementation(async () => []);
    await expect(IMPORT_TARGETS.products.insert("org", [{ name: "Mug", barcode: "222" }, { name: "Cup", barcode: "222" }])).rejects.toThrow(/two rows/);
    expect(query.mock.calls.some((c) => /INSERT INTO products/.test(String(c[0])))).toBe(false);
  });
});
