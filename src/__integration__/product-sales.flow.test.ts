/**
 * Sales by product against real rows: each document once, only what was really sold, whole days, one workspace.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { ProductSalesReport } from "@/lib/inventory/product-sales-pure";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

describeDb("sales by product", () => {
  let org: TestOrg;
  let other: TestOrg;
  const mug = randomUUID();
  const lamp = randomUUID();
  const lines = (qty: number) => JSON.stringify([{ description: "Mug", qty, unit_minor: 1000, tax_rate_bp: 0, product_id: mug }]);

  const invoice = async (dataId: string, qty: number, status: string, sentAt: string) => {
    const id = randomUUID();
    await sql(`INSERT INTO invoices (id, user_id, number, status, currency, subtotal_minor, total_minor, items, sent_at) VALUES ($1, $2, $3, $4, 'USD', $5, $5, $6, $7)`, [id, dataId, id.slice(0, 12), status, qty * 1000, lines(qty), sentAt]);
    return id;
  };
  const order = async (qty: number, status: string, over: { invoice?: string; channel?: string } = {}) => {
    const id = randomUUID();
    await sql(
      `INSERT INTO orders (id, user_id, number, status, customer_name, customer_email, items, subtotal_minor, total_minor, currency, invoice_id, channel, created_at) VALUES ($1, $2, $3, $4, 'x', 'x@example.com', $5, $6, $6, 'USD', $7, $8, '2026-03-10T12:00:00Z')`,
      [id, org.dataId, id.slice(0, 12), status, lines(qty), qty * 1000, over.invoice ?? null, over.channel ?? null]
    );
    return id;
  };
  const report = async (from = "2026-03-10", to = "2026-03-10") => {
    const route = await import("@/app/api/inventory/product-sales/route");
    return (await api<{ report: ProductSalesReport }>(route.GET, `/api/inventory/product-sales?from=${from}&to=${to}`, { expect: 200 })).body.report;
  };

  beforeAll(async () => {
    org = await createTestOrg("sales");
    other = await createTestOrg("sales2");
    setScope(org);
    for (const [id, name] of [[mug, "Mug"], [lamp, "Lamp"]]) {
      await sql(`INSERT INTO products (id, user_id, name, cost_minor, currency, track_stock, stock_on_hand, created_at) VALUES ($1, $2, $3, 400, 'USD', TRUE, 10, '2025-01-01T00:00:00Z')`, [id, org.dataId, name]);
    }
  });
  afterAll(async () => {
    setScope(null);
    await cleanupDataIds([org, other].filter(Boolean).map((o) => o.dataId));
  });

  it("counts every sale once and nothing that was not sold", async () => {
    await order(1, "paid");
    await order(50, "cancelled");
    await order(50, "pending_payment");
    await order(2, "fulfilled", { invoice: await invoice(org.dataId, 2, "paid", "2026-03-10T12:00:00Z") });
    const till = await order(4, "fulfilled", { channel: "pos" });
    await sql(`INSERT INTO pos_sales (id, user_id, register_id, status, items, order_id, client_uuid) VALUES ($1, $2, 'r', 'partially_refunded', $3, $4, $5)`, [
      randomUUID(), org.dataId, JSON.stringify([{ product_id: mug, name: "Mug", qty: 4, unit_minor: 1000, net_minor: 4000, refunded_qty: 1 }]), till, randomUUID(),
    ]);
    await invoice(org.dataId, 5, "sent", "2026-03-10T23:59:00Z");
    await invoice(org.dataId, 50, "draft", "2026-03-10T12:00:00Z");
    await invoice(org.dataId, 50, "void", "2026-03-10T12:00:00Z");
    await invoice(other.dataId, 50, "paid", "2026-03-10T12:00:00Z");
    const r = await report();
    expect(r.rows).toHaveLength(1);
    // 1 order + 2 with its invoice + 3 kept at the till + 5 invoiced.
    expect(r.rows[0]).toMatchObject({ name: "Mug", units: 11, net_minor: 11_000, profit_minor: 6_600 });
    expect(r.not_moving.map((x) => x.name)).toEqual(["Lamp"]);
  });

  it("ends a day at midnight", async () => {
    await invoice(org.dataId, 7, "sent", "2026-04-02T00:00:00Z");
    expect((await report("2026-04-01", "2026-04-01")).rows).toEqual([]);
    expect((await report("2026-04-02", "2026-04-02")).rows[0]).toMatchObject({ units: 7 });
  });

  it("shows another workspace nothing", async () => {
    setScope(other);
    const r = await report("2026-04-02", "2026-04-02");
    setScope(org);
    expect(r.rows).toEqual([]);
    expect(r.not_moving).toEqual([]);
  });
});
