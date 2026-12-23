/**
 * Products with options (size, colour …) through every place a product is used: the editor's API, the till, the online
 * shop, invoices, purchase orders, refunds, stock counts, the books and the CSV import and export. A product without
 * options must behave as before.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

interface P {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  track_stock: boolean;
  stock_on_hand: number;
  stock_reserved: number;
  unit_price_minor: number;
  cost_minor: number;
  parent_id: string | null;
  option_values: Record<string, string> | null;
  options: Array<{ name: string; values: string[] }> | null;
  variants?: P[];
}

describeDb("products with options", () => {
  let org: TestOrg;
  let other: TestOrg;
  let tee: P;
  let mug: P;
  let sm: P;
  let md: P;
  let lg: P;
  let locationId: string;
  let saleId: string;

  const get = async (id: string) => {
    const r = await import("@/app/api/products/[id]/route");
    return (await api<{ product: P }>(r.GET, `/api/products/${id}`, { params: { id }, expect: 200 })).body.product;
  };
  const onHand = async (id: string) => (await get(id)).stock_on_hand;
  const list = async (query: Record<string, string | number> = {}) => {
    const r = await import("@/app/api/products/route");
    return (await api<{ products: P[] }>(r.GET, "/api/products", { query, expect: 200 })).body.products;
  };
  const patch = async (id: string, json: Record<string, unknown>, expectStatus = 200) => {
    const r = await import("@/app/api/products/[id]/route");
    return (await api<{ product: P; detail?: string }>(r.PATCH, `/api/products/${id}`, { method: "PATCH", json, params: { id }, expect: expectStatus })).body;
  };
  const post = async (json: Record<string, unknown>, expectStatus = 201) => {
    const r = await import("@/app/api/products/route");
    return (await api<{ product: P; detail?: string }>(r.POST, "/api/products", { json, expect: expectStatus })).body;
  };
  const balance = async (key: string) => {
    const { processLedgerEvents } = await import("@/lib/ledger/posting");
    for (let i = 0; i < 3; i++) await processLedgerEvents(1000, { orgs: 50 });
    const r = await sqlOne<{ n: string }>(
      `SELECT COALESCE(SUM(l.base_debit_minor - l.base_credit_minor), 0) AS n FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE l.user_id = $1 AND a.system_key = $2`,
      [org.dataId, key]
    );
    return Number(r?.n ?? 0);
  };

  beforeAll(async () => {
    org = await createTestOrg("options");
    other = await createTestOrg("options-b");
    setScope(org);
    const ledger = await import("@/app/api/ledger/settings/enable/route");
    await api(ledger.POST, "/api/ledger/settings/enable", { json: { enabled: true, base_currency: "USD" }, expect: 200 });
    const { createLocation } = await import("@/lib/inventory/locations");
    locationId = (await createLocation(org.dataId, { name: "Shop floor", kind: "store" })).id;
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId, other.dataId]);
  });

  it("a product without options behaves as before", async () => {
    mug = (await post({ name: "Mug", sku: "MUG", unit_price_minor: 900, cost_minor: 300, currency: "USD", track_stock: true, stock_on_hand: 4, barcode: "4000000000001" })).product;
    expect(mug).toMatchObject({ options: null, parent_id: null, option_values: null, track_stock: true, stock_on_hand: 4, barcode: "4000000000001" });
    mug = (await patch(mug.id, { unit_price_minor: 950 })).product;
    expect(mug.unit_price_minor).toBe(950);
    expect((await list()).map((p) => p.id)).toEqual([mug.id]);
    expect((await list({ grouped: 1 }))[0].variants).toBeUndefined();
  });

  it("creates a product with options: each combination has its own price, barcode and stock", async () => {
    const body = await post({
      name: "Tee",
      sku: "TEE",
      unit_price_minor: 1500,
      cost_minor: 500,
      currency: "USD",
      track_stock: true,
      options: [{ name: "Size", values: ["S", "M", "L"] }],
      variants: [
        { values: { Size: "S" }, sku: "TEE-S", barcode: "4000000000011", stock_on_hand: 5 },
        { values: { Size: "M" }, sku: "TEE-M", barcode: "4000000000012", stock_on_hand: 6, unit_price_minor: 1700, cost_minor: 600 },
        { values: { Size: "L" }, sku: "TEE-L", stock_on_hand: 2 },
      ],
    });
    tee = (await list({ grouped: 1 })).find((p) => p.id === body.product.id)!;
    expect(tee).toMatchObject({ track_stock: false, stock_on_hand: 0, barcode: null, sku: "TEE" });
    expect(tee.variants!.map((v) => v.name)).toEqual(["Tee (S)", "Tee (M)", "Tee (L)"]);
    [sm, md, lg] = tee.variants!;
    expect(sm).toMatchObject({ parent_id: tee.id, unit_price_minor: 1500, cost_minor: 500, stock_on_hand: 5, barcode: "4000000000011", track_stock: true });
    expect(md).toMatchObject({ unit_price_minor: 1700, cost_minor: 600, stock_on_hand: 6 });
    // What can be sold or stocked: the choices, not the product that groups them.
    expect((await list()).map((p) => p.id).sort()).toEqual([mug.id, sm.id, md.id, lg.id].sort());
    expect((await list({ grouped: 1, q: "TEE-M" })).map((p) => p.id)).toEqual([tee.id]);
  });

  it("refuses what cannot be done, and leaves nothing behind", async () => {
    const before = (await sql(`SELECT id FROM products WHERE user_id = $1 AND deleted_at IS NULL`, [org.dataId])).length;
    const clash = await post({ name: "Cap", unit_price_minor: 100, options: [{ name: "Size", values: ["S"] }], variants: [{ values: { Size: "S" }, barcode: "4000000000001" }] }, 400);
    expect(clash.detail).toContain("Mug");
    expect((await sql(`SELECT id FROM products WHERE user_id = $1 AND deleted_at IS NULL`, [org.dataId])).length).toBe(before);
    // Stock first has to be zero before a product can get options.
    expect((await patch(mug.id, { options: [{ name: "Size", values: ["S"] }] }, 400)).detail).toContain("zero");
    // A choice with stock cannot be taken away.
    expect((await patch(tee.id, { options: [{ name: "Size", values: ["S", "M"] }], variants: [{ id: sm.id, values: { Size: "S" } }, { id: md.id, values: { Size: "M" } }] }, 400)).detail).toContain("in stock");
    expect((await patch(tee.id, { barcode: "123" }, 400)).detail).toBeTruthy();

    const adjust = await import("@/app/api/stock/adjust/route");
    await api(adjust.POST, "/api/stock/adjust", { json: { product_id: tee.id, location_id: locationId, kind: "receive", qty: 1 }, expect: 400 });
  });

  it("renaming a choice keeps its stock, and the shared details follow the main product", async () => {
    await patch(tee.id, {
      name: "Organic tee",
      options: [{ name: "Size", values: ["Small", "M", "L"] }],
      variants: [{ id: sm.id, values: { Size: "Small" } }, { id: md.id, values: { Size: "M" } }, { id: lg.id, values: { Size: "L" } }],
    });
    const after = await get(sm.id);
    expect(after).toMatchObject({ name: "Organic tee (Small)", stock_on_hand: 5, sku: "TEE-S", barcode: "4000000000011" });
    tee = (await list({ grouped: 1 })).find((p) => p.id === tee.id)!;
    [sm, md, lg] = tee.variants!;
  });

  it("the till sells a chosen combination and refunds it back into stock", async () => {
    const registers = await import("@/app/api/pos/registers/route");
    const registerId = (await api<{ register: { id: string } }>(registers.POST, "/api/pos/registers", { json: { name: "Till", location_id: locationId }, expect: 201 })).body.register.id;
    const sessions = await import("@/app/api/pos/sessions/route");
    await api(sessions.POST, "/api/pos/sessions", { json: { register_id: registerId, opening_float_minor: 0 }, expect: 201 });

    const products = await import("@/app/api/pos/products/route");
    const hit = await api<{ product: { id: string; parent_id: string; option_label: string; available: number } }>(products.GET, "/api/pos/products", { query: { barcode: "4000000000012", register_id: registerId }, expect: 200 });
    expect(hit.body.product).toMatchObject({ id: md.id, parent_id: tee.id, option_label: "M", available: 6 });
    const grid = await api<{ products: Array<{ id: string }> }>(products.GET, "/api/pos/products", { query: { q: "tee", register_id: registerId }, expect: 200 });
    expect(grid.body.products.map((p) => p.id)).not.toContain(tee.id);
    const choices = await api<{ products: Array<{ id: string }> }>(products.GET, "/api/pos/products", { query: { parent: tee.id, register_id: registerId }, expect: 200 });
    expect(choices.body.products.map((p) => p.id)).toEqual([sm.id, md.id, lg.id]);

    const sales = await import("@/app/api/pos/sales/route");
    const no = await api<{ error: string }>(sales.POST, "/api/pos/sales", { json: { client_uuid: randomUUID(), register_id: registerId, lines: [{ product_id: tee.id, qty: 1 }], tenders: [{ method: "cash", amount_minor: 100000 }] }, expect: 409 });
    expect(no.body.error).toBe("choose_option");

    const cogs = await balance("cogs");
    const sold = await api<{ sale: { id: string; total_minor: number } }>(sales.POST, "/api/pos/sales", { json: { client_uuid: randomUUID(), register_id: registerId, lines: [{ product_id: md.id, qty: 2 }], tenders: [{ method: "cash", amount_minor: 100000 }] }, expect: 201 });
    saleId = sold.body.sale.id;
    expect(sold.body.sale.total_minor).toBe(3400);
    expect(await onHand(md.id)).toBe(4);
    expect(await onHand(sm.id)).toBe(5);
    // The books carry the cost of the combination that was sold.
    expect((await balance("cogs")) - cogs).toBe(1200);

    const refunds = await import("@/app/api/pos/sales/[id]/refund/route");
    await api(refunds.POST, `/api/pos/sales/${saleId}/refund`, { json: { lines: [{ line: 0, qty: 1 }], restock: true }, params: { id: saleId }, expect: 201 });
    expect(await onHand(md.id)).toBe(5);
    expect((await balance("cogs")) - cogs).toBe(600);
  });

  it("an invoice takes the combination out of stock", async () => {
    const { createInvoice, sendInvoice } = await import("@/lib/money/invoices");
    const invoice = await createInvoice(org.dataId, { currency: "USD", items: [{ description: "Organic tee (Small)", qty: 2, unit_minor: 1500, tax_rate_bp: 0, product_id: sm.id }] });
    await sendInvoice(org.dataId, invoice.id, { to: "buyer@example.test" });
    expect(await onHand(sm.id)).toBe(3);
  });

  it("a purchase order receives stock into the combination, never the group", async () => {
    const suppliers = await import("@/app/api/suppliers/route");
    const supplier = (await api<{ supplier: { id: string } }>(suppliers.POST, "/api/suppliers", { json: { name: "Mill", email: "mill@example.test", currency: "USD" }, expect: 201 })).body.supplier;
    const orders = await import("@/app/api/purchase-orders/route");
    const line = (product_id: string) => ({ description: "Tees", qty: 10, unit_minor: 500, tax_rate_bp: 0, product_id });
    await api(orders.POST, "/api/purchase-orders", { json: { supplier_id: supplier.id, items: [line(tee.id)] }, expect: 400 });
    const po = (await api<{ purchase_order: { id: string } }>(orders.POST, "/api/purchase-orders", { json: { supplier_id: supplier.id, items: [line(lg.id)] }, expect: 201 })).body.purchase_order;
    const send = await import("@/app/api/purchase-orders/[id]/send/route");
    await api(send.POST, `/api/purchase-orders/${po.id}/send`, { json: {}, params: { id: po.id }, expect: 200 });
    const receive = await import("@/app/api/purchase-orders/[id]/receive/route");
    await api(receive.POST, `/api/purchase-orders/${po.id}/receive`, { json: { lines: [{ product_id: lg.id, qty: 10 }] }, params: { id: po.id }, expect: 200 });
    expect(await onHand(lg.id)).toBe(12);
    expect(await onHand(tee.id)).toBe(0);
  });

  it("a stock count lists each combination and corrects it", async () => {
    const { openCount, saveCountLines, applyCount } = await import("@/lib/inventory/counts");
    const count = await openCount(org.dataId, locationId);
    const ids = count.lines.map((l) => l.product_id);
    expect(ids).toEqual(expect.arrayContaining([sm.id, md.id, lg.id, mug.id]));
    expect(ids).not.toContain(tee.id);
    await saveCountLines(org.dataId, count.id, { lines: [{ product_id: lg.id, counted_qty: 11 }] });
    await applyCount(org.dataId, count.id);
    expect(await onHand(lg.id)).toBe(11);
  });

  it("the online shop lists the product once and sells the chosen combination", async () => {
    const storefront = await import("@/app/api/storefront/route");
    const slug = (await api<{ storefront: { slug: string } }>(storefront.PATCH, "/api/storefront", { method: "PATCH", json: { enabled: true, title: "Shop", pickup_enabled: true }, expect: 200 })).body.storefront.slug;
    const listed = await import("@/app/api/storefront/products/route");
    const staff = await api<{ products: Array<{ id: string }> }>(listed.GET, "/api/storefront/products", { expect: 200 });
    expect(staff.body.products.map((p) => p.id).sort()).toEqual([mug.id, tee.id].sort());
    await api(listed.PUT, "/api/storefront/products", { method: "PUT", json: { product_id: md.id, visible: true }, expect: 400 });
    await api(listed.PUT, "/api/storefront/products", { method: "PUT", json: { product_id: tee.id, visible: true }, expect: 200 });

    const shop = await import("@/app/api/shop/[org]/route");
    const front = await api<{ items: Array<{ id: string; price_minor: number; options?: Array<{ name: string; values: string[] }>; variants?: Array<{ id: string; values: Record<string, string>; price_minor: number; in_stock: boolean }> }> }>(shop.GET, `/api/shop/${slug}`, { params: { org: slug }, expect: 200 });
    expect(front.body.items.map((i) => i.id)).toEqual([tee.id]);
    expect(front.body.items[0].price_minor).toBe(1500);
    expect(front.body.items[0].options).toEqual([{ name: "Size", values: ["Small", "M", "L"] }]);
    expect(front.body.items[0].variants!.map((v) => v.id)).toEqual([sm.id, md.id, lg.id]);

    const cart = await import("@/app/api/shop/[org]/cart/route");
    const first = await api(cart.GET, `/api/shop/${slug}/cart`, { params: { org: slug }, expect: 200 });
    const cookie = (first.res.headers.get("set-cookie") ?? "").split(";")[0];
    const headers = { cookie };
    await api(cart.POST, `/api/shop/${slug}/cart`, { json: { product_id: tee.id, qty: 1 }, headers, params: { org: slug }, expect: 404 });
    const added = await api<{ cart: { items: Array<{ id: string; name: string; line_minor: number }> } }>(cart.POST, `/api/shop/${slug}/cart`, { json: { product_id: md.id, qty: 2 }, headers, params: { org: slug }, expect: 200 });
    expect(added.body.cart.items).toEqual([expect.objectContaining({ id: md.id, name: "Organic tee (M)", line_minor: 3400 })]);
    const checkout = await import("@/app/api/shop/[org]/checkout/route");
    await api(checkout.POST, `/api/shop/${slug}/checkout`, { json: { name: "Sam", email: "sam@example.test" }, headers, params: { org: slug }, expect: 201 });
    expect((await get(md.id)).stock_reserved).toBe(2);

    // Taking a combination off sale takes it out of the shop.
    await patch(tee.id, {
      options: [{ name: "Size", values: ["Small", "M", "L"] }],
      variants: [{ id: sm.id, values: { Size: "Small" }, active: false }, { id: md.id, values: { Size: "M" } }, { id: lg.id, values: { Size: "L" } }],
    });
    const later = await api<{ items: Array<{ options?: Array<{ values: string[] }>; variants?: unknown[] }> }>(shop.GET, `/api/shop/${slug}`, { params: { org: slug }, expect: 200 });
    expect(later.body.items[0].options![0].values).toEqual(["M", "L"]);
    expect(later.body.items[0].variants).toHaveLength(2);
  });

  it("CSV import makes one product with choices, and the same file twice adds nothing", async () => {
    setScope(other);
    const { runImport } = await import("@/lib/import/run");
    const { heuristicMapping } = await import("@/lib/import/mapping");
    const { IMPORT_TARGETS } = await import("@/lib/import/targets");
    const headers = ["sku", "name", "option1_name", "option1_value", "option2_name", "option2_value", "price", "cost", "stock", "barcode"];
    const rows = [
      ["H-S-R", "Hoodie", "Size", "S", "Colour", "Red", "30.00", "10.00", "3", "5000000000001"],
      ["H-S-B", "Hoodie", "", "S", "", "Blue", "30.00", "10.00", "0", ""],
      ["", "Hoodie", "", "M", "", "Red", "32.00", "11.00", "4", ""],
      ["PEN", "Pen", "", "", "", "", "2.00", "0.50", "9", ""],
    ];
    const target = IMPORT_TARGETS.products;
    const { mapping } = heuristicMapping(headers, rows, target);
    const first = await runImport(other.dataId, target, headers, rows, mapping, { recordJob: false });
    expect(first.errors).toEqual([]);
    expect(first.inserted).toBe(4);
    let grouped = await list({ grouped: 1 });
    expect(grouped.map((p) => p.name).sort()).toEqual(["Hoodie", "Pen"]);
    const hoodie = grouped.find((p) => p.name === "Hoodie")!;
    expect(hoodie.options).toEqual([{ name: "Size", values: ["S", "M"] }, { name: "Colour", values: ["Red", "Blue"] }]);
    expect(hoodie.variants!.map((v) => [v.name, v.stock_on_hand, v.unit_price_minor, v.sku])).toEqual([
      ["Hoodie (S / Red)", 3, 3000, "H-S-R"],
      ["Hoodie (S / Blue)", 0, 3000, "H-S-B"],
      ["Hoodie (M / Red)", 4, 3200, null],
    ]);

    const again = await runImport(other.dataId, target, headers, rows, mapping, { recordJob: false });
    expect(again.inserted).toBe(0);
    expect(again.skipped).toBe(4);

    // A later file adds a choice to the same product.
    const more = await runImport(other.dataId, target, headers, [["H-L-R", "Hoodie", "Size", "L", "Colour", "Red", "33.00", "12.00", "1", ""]], mapping, { recordJob: false });
    expect(more.errors).toEqual([]);
    grouped = await list({ grouped: 1 });
    expect(grouped.find((p) => p.name === "Hoodie")!.variants).toHaveLength(4);

    // One bad row does not take the good ones with it, or add anything twice.
    const mixed = await runImport(other.dataId, target, headers, [
      ["CLIP", "Clip", "", "", "", "", "1.00", "0.10", "5", ""],
      ["H-XL-R", "Hoodie", "Size", "XL", "Colour", "Red", "34.00", "12.00", "1", "5000000000001"],
      ["H-XL-B", "Hoodie", "Size", "XL", "Colour", "Blue", "34.00", "12.00", "1", ""],
      ["X", "Pen", "Size", "S", "", "", "1.00", "0.10", "1", ""],
    ], mapping, { recordJob: false });
    expect(mixed.inserted).toBe(2);
    expect(mixed.errors.map((e) => e.row).sort()).toEqual([2, 4]);
    expect((await sql(`SELECT id FROM products WHERE user_id = $1 AND name = 'Clip' AND deleted_at IS NULL`, [other.dataId]))).toHaveLength(1);
  });

  it("the CSV export can be imported again and gives the same products", async () => {
    setScope(org);
    const route = await import("@/app/api/export/[entity]/route");
    const csv = await api<string>(route.GET, "/api/export/products", { query: { format: "csv" }, params: { entity: "products" }, expect: 200 });
    const { parseCsv } = await import("@/lib/import/parse");
    const parsed = parseCsv(String(csv.body));
    expect(parsed.rows.map((r) => r[parsed.headers.indexOf("name")]).sort()).toEqual(["Mug", "Organic tee", "Organic tee", "Organic tee"]);

    // Into another business, whose SKUs are its own.
    const third = await createTestOrg("options-c");
    try {
      setScope(third);
      const { runImport } = await import("@/lib/import/run");
      const { heuristicMapping } = await import("@/lib/import/mapping");
      const { IMPORT_TARGETS } = await import("@/lib/import/targets");
      const { mapping } = heuristicMapping(parsed.headers, parsed.rows, IMPORT_TARGETS.products);
      const out = await runImport(third.dataId, IMPORT_TARGETS.products, parsed.headers, parsed.rows, mapping, { recordJob: false });
      expect(out.errors).toEqual([]);
      const copy = await list({ grouped: 1 });
      expect(copy.map((p) => p.name).sort()).toEqual(["Mug", "Organic tee"]);
      const copied = copy.find((p) => p.name === "Organic tee")!;
      expect(copied.variants!.map((v) => [v.option_values!.Size, v.sku, v.barcode, v.unit_price_minor, v.cost_minor])).toEqual(
        (await (async () => {
          setScope(org);
          const source = (await list({ grouped: 1, inactive: 1 })).find((p) => p.id === tee.id)!;
          setScope(third);
          return source;
        })()).variants!.map((v) => [v.option_values!.Size, v.sku, v.barcode, v.unit_price_minor, v.cost_minor])
      );
    } finally {
      await cleanupDataIds([third.dataId]);
    }
  });

  it("removing the options turns it back into a plain product once its choices are empty", async () => {
    setScope(org);
    const cap = (await post({ name: "Cap", unit_price_minor: 500, track_stock: true, options: [{ name: "Colour", values: ["Red", "Blue"] }] })).product;
    expect((await list({ grouped: 1, q: "Cap" }))[0].variants).toHaveLength(2);
    const plain = (await patch(cap.id, { options: [] })).product;
    expect(plain).toMatchObject({ options: null, track_stock: true });
    expect((await list({ q: "Cap" })).map((p) => p.id)).toEqual([cap.id]);
  });
});
