/**
 * Review fixes for shop, stock and purchasing, against a real Postgres: a payment that lands during a cancellation,
 * billing an order closed short, gift cards and loyalty points at the till, an interrupted sale, and returns.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const stockOf = async (id: string) => sqlOne<{ stock_on_hand: number; stock_reserved: number }>(`SELECT stock_on_hand, stock_reserved FROM products WHERE id = $1`, [id]);

describeDb("shop, stock and purchasing: review fixes", () => {
  let org: TestOrg;

  beforeAll(async () => {
    org = await createTestOrg("shop15r");
    setScope(org);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  async function product(name: string, onHand: number, extra: Record<string, unknown> = {}) {
    const { createProduct } = await import("@/lib/inventory/products");
    return createProduct(org.dataId, { name, sku: null, kind: "product", unit: "each", unit_price_minor: 1000, cost_minor: 0, currency: "USD", tax_rate_bp: 0, track_stock: true, stock_on_hand: onHand, reorder_point: 0, active: true, ...extra });
  }

  it("a card payment that lands after the order was claimed as cancelled brings the order back", async () => {
    const { insertOrder, linkOrderInvoice, finishUnpaidCancel, getOrder } = await import("@/lib/storefront/orders");
    const { reserveForOrder } = await import("@/lib/inventory/stock");
    const { createInvoice, recordPayment, getInvoice } = await import("@/lib/money/invoices");
    const lamp = await product("Lamp", 5);
    const lines = [{ description: "Lamp", qty: 2, unit_minor: 1000, tax_rate_bp: 0, product_id: lamp.id }];
    const order = await insertOrder(org.dataId, { customer_name: "Ada", customer_email: "ada@example.test", items: lines, subtotal_minor: 2000, tax_minor: 0, shipping_minor: 0, total_minor: 2000, currency: "USD", tax_breakdown: [], consent_marketing: false });
    await reserveForOrder(org.dataId, order.id, lines);
    const inv = await createInvoice(org.dataId, { currency: "USD", items: lines, terms_days: 0 });
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [inv.id]);
    await linkOrderInvoice(org.dataId, order.id, inv.id);

    // The sweep has claimed the order; the webhook now records the money before the invoice is voided.
    await sql(`UPDATE orders SET status = 'cancelled', cancelled_at = NOW() WHERE id = $1`, [order.id]);
    await recordPayment({ invoiceId: inv.id, provider: "stripe", providerRef: `pi_${order.id}`, amountMinor: 2000, currency: "USD" });
    const released = await finishUnpaidCancel(org.dataId, order);

    expect(released).toBe(0);
    expect((await getOrder(org.dataId, order.id))?.status).toBe("paid");
    expect((await getInvoice(org.dataId, inv.id))?.status).toBe("paid");
    expect(await stockOf(lamp.id)).toMatchObject({ stock_on_hand: 3, stock_reserved: 0 });
  });

  it("an order closed short is billed for what arrived", async () => {
    const { createSupplier } = await import("@/lib/procurement/suppliers");
    const { createPurchaseOrder, closePurchaseOrderShort } = await import("@/lib/procurement/purchase-orders");
    const { receivePurchaseOrder } = await import("@/lib/procurement/receiving");
    const { createBillFromPO } = await import("@/lib/procurement/bills");
    const supplier = await createSupplier(org.dataId, { name: "Short Supply", email: "ss@example.test", payment_terms_days: 30, currency: "USD", active: true } as never);
    const nail = await product("Nail", 0);
    const po = await createPurchaseOrder(org.dataId, { supplier_id: supplier.id, currency: "USD", items: [{ description: "Nail", qty: 10, unit_minor: 200, tax_rate_bp: 0, product_id: nail.id }, { description: "Freight", qty: 1, unit_minor: 500, tax_rate_bp: 0 }] });
    await sql(`UPDATE purchase_orders SET status = 'sent' WHERE id = $1`, [po.id]);
    await receivePurchaseOrder(org.dataId, po.id, { lines: [{ product_id: nail.id, qty: 4 }] });
    await closePurchaseOrderShort(org.dataId, po.id);
    const bill = await createBillFromPO(org.dataId, po.id);
    expect(bill.total_minor).toBe(1300); // 4 x 200 + freight
  });

  it("till: a gift card earns no points, and an interrupted sale leaves no card behind", async () => {
    const { createRegister } = await import("@/lib/pos/registers");
    const { openSession } = await import("@/lib/pos/sessions");
    const { completeSale, recoverStaleSale } = await import("@/lib/pos/sales");
    const { updateProgram, getAccount } = await import("@/lib/engagement/loyalty");
    await updateProgram(org.dataId, { enabled: true, points_per_unit: 1 } as never);
    const [contact] = await sql<{ id: string }>(`INSERT INTO crm_contacts (id, user_id, full_name, email) VALUES ($2, $1, 'Gil', 'gil@example.test') RETURNING id`, [org.dataId, crypto.randomUUID()]);
    const card = await product("Gift card 20", 0, { unit_price_minor: 2000, track_stock: false, is_gift_card: true });
    const pen = await product("Pen", 9, { unit_price_minor: 300 });
    const register = await createRegister(org.dataId, { name: "Till 2", currency: "USD" });
    await openSession(org.dataId, { register_id: register.id, opening_float_minor: 0 }, org.userId);
    const actor = { userId: org.userId, role: "owner" };

    const res = await completeSale(org.dataId, actor, { client_uuid: crypto.randomUUID(), register_id: register.id, contact_id: contact.id, lines: [{ product_id: card.id, qty: 1 }, { product_id: pen.id, qty: 1 }], tenders: [{ method: "cash", amount_minor: 2300 }] } as never);
    // Only the pen (3.00) counts; with the card it would have been 23.
    expect((await getAccount(org.dataId, contact.id))?.balance).toBe(3);

    // As if the request had died before finishing.
    await sql(`UPDATE pos_sales SET status = 'processing', updated_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [res.sale.id]);
    expect(await recoverStaleSale(org.dataId, res.sale.id)).toBe(true);
    expect(await sql(`SELECT id FROM gift_cards WHERE user_id = $1 AND order_id = $2`, [org.dataId, res.sale.order_id])).toHaveLength(0);
  });
});
