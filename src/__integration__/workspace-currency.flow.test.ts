/**
 * Workspace currency: what a new quote, invoice, recurring schedule, product, till, shop and import start in.
 * An organisation that picked INR gets INR everywhere it did not pick otherwise; one that never chose still gets USD;
 * an explicit currency on a document wins; existing records are never rewritten; the books' base currency follows.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { cleanupDataIds, createTestOrg, describeDb, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

describeDb("workspace currency defaults", () => {
  let inr: TestOrg;
  let plain: TestOrg;

  beforeAll(async () => {
    inr = await createTestOrg("currency-inr");
    plain = await createTestOrg("currency-plain");
    const { updateOrgSettings } = await import("@/lib/org-settings");
    await updateOrgSettings(inr.dataId, { currency: "INR" });
  });
  afterAll(async () => {
    await cleanupDataIds([inr.dataId, plain.dataId]);
  });

  const items = [{ description: "Work", qty: 1, unit_minor: 10_000, tax_rate_bp: 0 }];

  it("invoices and quotes start in the workspace currency, and keep an explicit one", async () => {
    const { createInvoice } = await import("@/lib/money/invoices");
    const { createQuote } = await import("@/lib/money/quotes");
    expect((await createInvoice(inr.dataId, { items })).currency).toBe("INR");
    expect((await createQuote(inr.dataId, { items })).currency).toBe("INR");
    expect((await createInvoice(inr.dataId, { items, currency: "usd" })).currency).toBe("USD");
    expect((await createInvoice(plain.dataId, { items })).currency).toBe("USD");
  });

  it("a recurring schedule and a product start in the workspace currency", async () => {
    const { createSchedule } = await import("@/lib/money/recurring");
    const { createProduct, ProductInputSchema } = await import("@/lib/inventory/products");
    const s = await createSchedule(inr.dataId, { name: "Retainer", items, interval: "month", interval_count: 1, next_run_at: new Date(Date.now() + 86_400_000).toISOString(), auto_send: false } as never);
    expect(s.currency).toBe("INR");
    expect((await createProduct(inr.dataId, ProductInputSchema.parse({ name: "Tea", unit_price_minor: 5000 }))).currency).toBe("INR");
    expect((await createProduct(inr.dataId, ProductInputSchema.parse({ name: "Imported tea", currency: "GBP" }))).currency).toBe("GBP");
    expect((await createProduct(plain.dataId, ProductInputSchema.parse({ name: "Tea" }))).currency).toBe("USD");
  });

  it("an import without a currency column stores the workspace currency", async () => {
    const { runImport } = await import("@/lib/import/run");
    const { IMPORT_TARGETS } = await import("@/lib/import/targets");
    const target = IMPORT_TARGETS.products;
    const res = await runImport(inr.dataId, target, ["Name", "Price"], [["Imported chai", "12.50"]], { name: "Name", unit_price_minor: "Price" }, { recordJob: false });
    expect(res.inserted).toBe(1);
    const row = await sqlOne<{ currency: string; unit_price_minor: string }>(`SELECT currency, unit_price_minor FROM products WHERE user_id = $1 AND name = 'Imported chai'`, [inr.dataId]);
    expect(row?.currency).toBe("INR");
    expect(Number(row?.unit_price_minor)).toBe(1250);
  });

  it("a shop that was never set up uses the workspace currency", async () => {
    const { getStorefront } = await import("@/lib/storefront/settings");
    expect((await getStorefront(inr.dataId)).currency).toBe("INR");
    expect((await getStorefront(plain.dataId)).currency).toBe("USD");
  });

  it("existing records keep their currency when the workspace currency changes", async () => {
    const before = await sql<{ currency: string }>(`SELECT currency FROM invoices WHERE user_id = $1 ORDER BY created_at`, [inr.dataId]);
    const { updateOrgSettings } = await import("@/lib/org-settings");
    await updateOrgSettings(inr.dataId, { currency: "EUR" });
    const after = await sql<{ currency: string }>(`SELECT currency FROM invoices WHERE user_id = $1 ORDER BY created_at`, [inr.dataId]);
    expect(after).toEqual(before);
  });
});
