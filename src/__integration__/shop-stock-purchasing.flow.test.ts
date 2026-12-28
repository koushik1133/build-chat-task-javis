/**
 * Shop, stock and purchasing (Phase 15), against a real Postgres:
 * abandoned checkouts → credit-sale stock → restock → foreign-currency / tax-inclusive receiving →
 * supplier return + debit note (stock, bill credit, books) → close short.
 *
 * Needs aws/migrations.sql AND aws/phase15/shop.sql applied.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const stockOf = async (id: string) => sqlOne<{ stock_on_hand: number; stock_reserved: number; cost_minor: string }>(`SELECT stock_on_hand, stock_reserved, cost_minor FROM products WHERE id = $1`, [id]);

describeDb("shop, stock and purchasing", () => {
  let org: TestOrg;

  beforeAll(async () => {
    org = await createTestOrg("shop15");
    setScope(org);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  async function product(name: string, onHand: number, extra: Record<string, unknown> = {}) {
    const { createProduct } = await import("@/lib/inventory/products");
    return createProduct(org.dataId, { name, sku: null, kind: "product", unit: "each", unit_price_minor: 1000, cost_minor: 0, currency: "USD", tax_rate_bp: 0, track_stock: true, stock_on_hand: onHand, reorder_point: 0, active: true, ...extra });
  }

  it("abandoned checkout: cancelled once, stock released, invoice voided; a paid order is never touched", async () => {
    const { insertOrder, linkOrderInvoice } = await import("@/lib/storefront/orders");
    const { reserveForOrder } = await import("@/lib/inventory/stock");
    const { createInvoice } = await import("@/lib/money/invoices");
    const { sweepAbandonedOrders } = await import("@/lib/storefront/abandoned-orders");
    const widget = await product("Widget", 5);
    const lines = [{ description: "Widget", qty: 2, unit_minor: 1000, tax_rate_bp: 0, product_id: widget.id }];
    const base = { customer_name: "Sam", customer_email: "sam@example.test", items: lines, subtotal_minor: 2000, tax_minor: 0, shipping_minor: 0, total_minor: 2000, currency: "USD", tax_breakdown: [], consent_marketing: false };

    const abandoned = await insertOrder(org.dataId, base);
    await reserveForOrder(org.dataId, abandoned.id, lines);
    const inv = await createInvoice(org.dataId, { currency: "USD", items: lines, terms_days: 0 });
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [inv.id]);
    await linkOrderInvoice(org.dataId, abandoned.id, inv.id);

    const paid = await insertOrder(org.dataId, base);
    await sql(`UPDATE orders SET status = 'paid', paid_at = NOW() WHERE id = $1`, [paid.id]);
    const fresh = await insertOrder(org.dataId, base); // recent: still inside the hold

    expect(Number((await stockOf(widget.id))?.stock_reserved)).toBe(2);
    await sql(`UPDATE orders SET created_at = NOW() - INTERVAL '3 hours' WHERE id = ANY($1::text[])`, [[abandoned.id, paid.id]]);

    // Two sweeps at the same moment: exactly one cancels.
    const [a, b] = await Promise.all([sweepAbandonedOrders(), sweepAbandonedOrders()]);
    expect(a.cancelled + b.cancelled).toBe(1);

    expect((await sqlOne<{ status: string }>(`SELECT status FROM orders WHERE id = $1`, [abandoned.id]))?.status).toBe("cancelled");
    expect((await sqlOne<{ status: string }>(`SELECT status FROM orders WHERE id = $1`, [paid.id]))?.status).toBe("paid");
    expect((await sqlOne<{ status: string }>(`SELECT status FROM orders WHERE id = $1`, [fresh.id]))?.status).toBe("pending_payment");
    expect((await sqlOne<{ status: string }>(`SELECT status FROM invoices WHERE id = $1`, [inv.id]))?.status).toBe("void");
    expect(Number((await stockOf(widget.id))?.stock_reserved)).toBe(0);
    // A later run changes nothing.
    expect((await sweepAbandonedOrders()).cancelled).toBe(0);
  });

  it("credit sale: goods leave stock when the invoice is issued, the payment later takes nothing twice, a void gives them back", async () => {
    const { createInvoice } = await import("@/lib/money/invoices");
    const { issueStockForInvoice, returnStockForVoidedInvoice } = await import("@/lib/inventory/invoice-stock");
    const { consumeForInvoice } = await import("@/lib/inventory/stock");
    const bolt = await product("Bolt", 10);
    const lines = [{ description: "Bolt", qty: 3, unit_minor: 1000, tax_rate_bp: 0, product_id: bolt.id }];
    const inv = await createInvoice(org.dataId, { currency: "USD", items: lines, terms_days: 30 });
    await issueStockForInvoice(org.dataId, inv.id); // draft: nothing
    expect((await stockOf(bolt.id))?.stock_on_hand).toBe(10);
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [inv.id]);
    await issueStockForInvoice(org.dataId, inv.id);
    await issueStockForInvoice(org.dataId, inv.id);
    expect((await stockOf(bolt.id))?.stock_on_hand).toBe(7);
    // The payment path calls the same function: still 7.
    await consumeForInvoice(org.dataId, inv.id, lines, {});
    expect((await stockOf(bolt.id))?.stock_on_hand).toBe(7);

    await sql(`UPDATE invoices SET status = 'void' WHERE id = $1`, [inv.id]);
    expect(await returnStockForVoidedInvoice(org.dataId, inv.id)).toBe(3);
    expect(await returnStockForVoidedInvoice(org.dataId, inv.id)).toBe(0);
    expect((await stockOf(bolt.id))?.stock_on_hand).toBe(10);
  });

  it("restock: only what was taken, never an untracked product, never twice", async () => {
    const { createInvoice } = await import("@/lib/money/invoices");
    const { issueStockForInvoice } = await import("@/lib/inventory/invoice-stock");
    const { restockSoldGoods } = await import("@/lib/inventory/restock");
    const nut = await product("Nut", 10);
    const service = await product("Delivery", 0, { kind: "service", track_stock: false });
    const lines = [
      { description: "Nut", qty: 4, unit_minor: 100, tax_rate_bp: 0, product_id: nut.id },
      { description: "Delivery", qty: 1, unit_minor: 500, tax_rate_bp: 0, product_id: service.id },
    ];
    const inv = await createInvoice(org.dataId, { currency: "USD", items: lines, terms_days: 0 });
    await sql(`UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1`, [inv.id]);
    await issueStockForInvoice(org.dataId, inv.id);
    expect((await stockOf(nut.id))?.stock_on_hand).toBe(6);

    // A real return belongs to the order: its receipts are counted when the order is restocked later.
    await sql(`INSERT INTO return_requests (id, user_id, order_id, status, items) VALUES ('ret-1', $1, 'order-x', 'received', '[]')`, [org.dataId]);
    const back = await restockSoldGoods(org.dataId, { invoiceId: inv.id, orderId: "order-x", lines: [{ product_id: nut.id, qty: 1 }, { product_id: service.id, qty: 1 }], ref: { kind: "return", id: "ret-1" } });
    expect(back.restocked.map((r) => [r.product_id, r.qty])).toEqual([[nut.id, 1]]);
    expect((await sqlOne<{ track_stock: boolean }>(`SELECT track_stock FROM products WHERE id = $1`, [service.id]))?.track_stock).toBe(false);
    const rest = await restockSoldGoods(org.dataId, { invoiceId: inv.id, orderId: "order-x", ref: { kind: "order", id: "order-x" } });
    expect(rest.restocked.reduce((s, r) => s + r.qty, 0)).toBe(3);
    const again = await restockSoldGoods(org.dataId, { invoiceId: inv.id, orderId: "order-x", ref: { kind: "order", id: "order-x" } });
    expect(again.restocked).toEqual([]);
    expect((await stockOf(nut.id))?.stock_on_hand).toBe(10);
  });

  it("receiving: tax-inclusive foreign-currency prices are converted and the tax is not part of the cost", async () => {
    const { createSupplier } = await import("@/lib/procurement/suppliers");
    const { createPurchaseOrder, sendPurchaseOrder } = await import("@/lib/procurement/purchase-orders");
    const { receivePurchaseOrder } = await import("@/lib/procurement/receiving");
    const { upsertFxRate } = await import("@/lib/money/fx");
    const { updateBillingSettings } = await import("@/lib/money/settings");
    void sendPurchaseOrder;
    await updateBillingSettings(org.dataId, { prices_include_tax: true });
    await upsertFxRate(org.dataId, { base: "EUR", quote: "USD", rate: "1.10" });
    const supplier = await createSupplier(org.dataId, { name: "Euro Parts", email: "eu@example.test", payment_terms_days: 30, currency: "EUR", active: true } as never);
    const gear = await product("Gear", 0);
    // EUR 12.00 gross at 20% VAT = EUR 10.00 net = USD 11.00.
    const po = await createPurchaseOrder(org.dataId, { supplier_id: supplier.id, currency: "EUR", items: [{ description: "Gear", qty: 5, unit_minor: 1200, tax_rate_bp: 2000, product_id: gear.id }] });
    await sql(`UPDATE purchase_orders SET status = 'sent' WHERE id = $1`, [po.id]);
    await receivePurchaseOrder(org.dataId, po.id, { lines: [{ product_id: gear.id, qty: 5 }] });
    expect(Number((await stockOf(gear.id))?.cost_minor)).toBe(1100);

    // No rate for GBP: the receipt is refused and nothing moves.
    const gbp = await createSupplier(org.dataId, { name: "UK Parts", email: "uk@example.test", payment_terms_days: 30, currency: "GBP", active: true } as never);
    const po2 = await createPurchaseOrder(org.dataId, { supplier_id: gbp.id, currency: "GBP", items: [{ description: "Gear", qty: 1, unit_minor: 1000, tax_rate_bp: 0, product_id: gear.id }] });
    await sql(`UPDATE purchase_orders SET status = 'sent' WHERE id = $1`, [po2.id]);
    await expect(receivePurchaseOrder(org.dataId, po2.id, { lines: [{ product_id: gear.id, qty: 1 }] })).rejects.toThrow(/exchange rate/);
    expect((await stockOf(gear.id))?.stock_on_hand).toBe(5);
    await updateBillingSettings(org.dataId, { prices_include_tax: false });
  });

  it("supplier return: stock down, debit note, bill credited, capped, idempotent; close short", async () => {
    const { createSupplier } = await import("@/lib/procurement/suppliers");
    const { createPurchaseOrder, closePurchaseOrderShort, getPurchaseOrder } = await import("@/lib/procurement/purchase-orders");
    const { receivePurchaseOrder } = await import("@/lib/procurement/receiving");
    const { createBillFromPO, getSupplierBill } = await import("@/lib/procurement/bills");
    const { createDebitNote, listDebitNotes } = await import("@/lib/procurement/debit-notes");
    const supplier = await createSupplier(org.dataId, { name: "Local Supply", email: "ls@example.test", payment_terms_days: 30, currency: "USD", active: true } as never);
    const cog = await product("Cog", 0);
    const po = await createPurchaseOrder(org.dataId, { supplier_id: supplier.id, currency: "USD", items: [{ description: "Cog", qty: 10, unit_minor: 200, tax_rate_bp: 1000, product_id: cog.id }] });
    await sql(`UPDATE purchase_orders SET status = 'sent' WHERE id = $1`, [po.id]);
    await receivePurchaseOrder(org.dataId, po.id, { lines: [{ product_id: cog.id, qty: 6 }] });
    const bill = await createBillFromPO(org.dataId, po.id);
    expect(bill.total_minor).toBe(2200);

    const key = "return-key-0001";
    const out = await createDebitNote(org.dataId, po.id, { lines: [{ product_id: cog.id, qty: 4 }], reason: "damaged", request_key: key }, org.userId);
    expect(out.debit_note.total_minor).toBe(880); // 4 x 200 + 10% tax
    expect(out.debit_note.applied_minor).toBe(880);
    expect((await stockOf(cog.id))?.stock_on_hand).toBe(2);
    const billAfter = await getSupplierBill(org.dataId, bill.id);
    expect(billAfter?.credited_minor).toBe(880);
    expect(billAfter?.outstanding_minor).toBe(1320);

    // Same key again: the same note, nothing moves twice.
    const again = await createDebitNote(org.dataId, po.id, { lines: [{ product_id: cog.id, qty: 4 }], request_key: key }, org.userId);
    expect(again.debit_note.id).toBe(out.debit_note.id);
    expect((await stockOf(cog.id))?.stock_on_hand).toBe(2);
    expect(await listDebitNotes(org.dataId, { purchaseOrderId: po.id })).toHaveLength(1);

    // Only 2 more were received-and-kept; asking for 3 is refused.
    await expect(createDebitNote(org.dataId, po.id, { lines: [{ product_id: cog.id, qty: 3 }] }, org.userId)).rejects.toThrow(/Only 2/);
    // Bookkeeping is off here: nothing posted.
    expect(await sql(`SELECT id FROM journal_entries WHERE user_id = $1 AND source_kind = 'debit_note'`, [org.dataId])).toHaveLength(0);

    // The rest of the order will never arrive.
    const closed = await closePurchaseOrderShort(org.dataId, po.id, { note: "supplier out of stock" });
    expect(closed.status).toBe("received");
    expect(closed.closed_short_at).not.toBeNull();
    await expect(receivePurchaseOrder(org.dataId, po.id, { lines: [{ product_id: cog.id, qty: 1 }] })).rejects.toThrow(/already fully received/);
    expect((await getPurchaseOrder(org.dataId, po.id))?.closed_short_note).toBe("supplier out of stock");
  });

  it("with bookkeeping on, a debit note posts one balanced entry (payable down, inventory adjustment and input tax up)", async () => {
    const { setBookkeeping } = await import("@/lib/ledger/accounts");
    const { createSupplier } = await import("@/lib/procurement/suppliers");
    const { createPurchaseOrder } = await import("@/lib/procurement/purchase-orders");
    const { receivePurchaseOrder } = await import("@/lib/procurement/receiving");
    const { createDebitNote } = await import("@/lib/procurement/debit-notes");
    await setBookkeeping(org.dataId, { enabled: true, base_currency: "USD", start_date: "2020-01-01" });
    const supplier = await createSupplier(org.dataId, { name: "Books Supply", email: "bs@example.test", payment_terms_days: 30, currency: "USD", active: true } as never);
    const pin = await product("Pin", 0);
    const po = await createPurchaseOrder(org.dataId, { supplier_id: supplier.id, currency: "USD", items: [{ description: "Pin", qty: 5, unit_minor: 100, tax_rate_bp: 1000, product_id: pin.id }] });
    await sql(`UPDATE purchase_orders SET status = 'sent' WHERE id = $1`, [po.id]);
    await receivePurchaseOrder(org.dataId, po.id, { lines: [{ product_id: pin.id, qty: 5 }] });
    const { debit_note } = await createDebitNote(org.dataId, po.id, { lines: [{ product_id: pin.id, qty: 2 }] }, org.userId);
    expect(debit_note.total_minor).toBe(220);
    const lines = await sql<{ code: string; system_key: string | null; debit_minor: string; credit_minor: string }>(
      `SELECT a.code, a.system_key, l.debit_minor, l.credit_minor FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN ledger_accounts a ON a.id = l.account_id
        WHERE e.user_id = $1 AND e.source_kind = 'debit_note' AND e.source_id = $2`,
      [org.dataId, debit_note.id]
    );
    const d = lines.reduce((s, l) => s + Number(l.debit_minor), 0);
    const c = lines.reduce((s, l) => s + Number(l.credit_minor), 0);
    expect(d).toBe(220);
    expect(c).toBe(220);
    expect(lines.find((l) => l.system_key === "ap")?.debit_minor).toBe("220");
    expect(lines.find((l) => l.system_key === "inventory_adjustment")?.credit_minor).toBe("200");
    expect(lines.find((l) => l.system_key === "tax_receivable")?.credit_minor).toBe("20");
  });

  it("till: a gift card product issues a card with a code and balance, refuses discounts, and the sale cannot be voided", async () => {
    const { createRegister } = await import("@/lib/pos/registers");
    const { openSession } = await import("@/lib/pos/sessions");
    const { completeSale, voidSale } = await import("@/lib/pos/sales");
    const { findUsableCard } = await import("@/lib/engagement/giftcards");
    const { giftCardMinorForPosSale } = await import("@/lib/pos/giftcards");
    const { updateProduct } = await import("@/lib/inventory/products");
    const card = await product("Gift card 50", 0, { unit_price_minor: 5000, tax_rate_bp: 1000, track_stock: false, is_gift_card: true });
    // Flagged as a gift card: never taxed, never stock tracked.
    expect(card.is_gift_card).toBe(true);
    expect(card.tax_rate_bp).toBe(0);
    expect(card.track_stock).toBe(false);
    const mug = await product("Mug", 3, { unit_price_minor: 800 });
    const register = await createRegister(org.dataId, { name: "Front till", currency: "USD" });
    await openSession(org.dataId, { register_id: register.id, opening_float_minor: 0 }, org.userId);
    const actor = { userId: org.userId, role: "owner" };

    const uuid = crypto.randomUUID();
    const res = await completeSale(org.dataId, actor, { client_uuid: uuid, register_id: register.id, lines: [{ product_id: card.id, qty: 2 }, { product_id: mug.id, qty: 1 }], tenders: [{ method: "cash", amount_minor: 10800 }] } as never);
    expect(res.sale.total_minor).toBe(10800);
    expect(res.gift_cards).toHaveLength(2);
    for (const c of res.gift_cards ?? []) {
      expect(c.amount_minor).toBe(5000);
      expect(c.code).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
      const usable = await findUsableCard(org.dataId, c.code as string);
      expect(usable?.balance_minor).toBe(5000);
      expect(usable?.order_id).toBe(res.sale.order_id);
    }
    expect(await giftCardMinorForPosSale(org.dataId, res.sale.id)).toBe(10000);
    expect((await stockOf(mug.id))?.stock_on_hand).toBe(2);
    // Replaying the same sale returns it again but never the codes.
    const replay = await completeSale(org.dataId, actor, { client_uuid: uuid, register_id: register.id, lines: [{ product_id: card.id, qty: 2 }], tenders: [{ method: "cash", amount_minor: 10800 }] } as never);
    expect(replay.duplicate).toBe(true);
    expect(replay.gift_cards).toBeUndefined();
    expect(await sql(`SELECT id FROM gift_cards WHERE user_id = $1 AND order_id = $2`, [org.dataId, res.sale.order_id])).toHaveLength(2);

    // A discount on a card would make it worth more than was paid.
    await expect(completeSale(org.dataId, actor, { client_uuid: crypto.randomUUID(), register_id: register.id, lines: [{ product_id: card.id, qty: 1, discount: { type: "percent", value: 1000 } }], tenders: [{ method: "cash", amount_minor: 5000 }] } as never)).rejects.toMatchObject({ code: "gift_card_discount" });
    // The sale holds a card: void goes through the card, not the sale.
    await expect(voidSale(org.dataId, actor, res.sale.id, {})).rejects.toMatchObject({ code: "gift_card_sale" });

    // Unmarking the product later does not touch cards already sold.
    await updateProduct(org.dataId, card.id, { is_gift_card: false });
    expect(await sql(`SELECT id FROM gift_cards WHERE user_id = $1 AND order_id = $2`, [org.dataId, res.sale.order_id])).toHaveLength(2);
  });

  it("stock count: selling while counting is not mistaken for shrinkage, in either order", async () => {
    const { createLocation } = await import("@/lib/inventory/locations");
    const { adjustStock } = await import("@/lib/inventory/stock");
    const { openCount, saveCountLines, applyCount } = await import("@/lib/inventory/counts");
    const loc = await createLocation(org.dataId, { name: "Counted shop", kind: "store" });
    const a = await product("Count A", 0);
    const b = await product("Count B", 0);
    await adjustStock(org.dataId, a.id, { kind: "receive", qty: 10, location_id: loc.id });
    await adjustStock(org.dataId, b.id, { kind: "receive", qty: 10, location_id: loc.id });
    const count = await openCount(org.dataId, loc.id, org.userId);
    // A: two sold BEFORE the shelf was counted (shelf shows 8). B: counted at 10, then two sold before applying.
    await adjustStock(org.dataId, a.id, { kind: "consume", qty: 2, location_id: loc.id });
    await saveCountLines(org.dataId, count.id, { lines: [{ product_id: a.id, counted_qty: 8 }, { product_id: b.id, counted_qty: 10 }] });
    await adjustStock(org.dataId, b.id, { kind: "consume", qty: 2, location_id: loc.id });
    const done = await applyCount(org.dataId, count.id, org.userId);
    expect(done.status).toBe("applied");
    expect((await stockOf(a.id))?.stock_on_hand).toBe(8); // the old code removed another 2 and showed 6
    expect((await stockOf(b.id))?.stock_on_hand).toBe(8);
    expect(await sql(`SELECT id FROM stock_movements WHERE user_id = $1 AND ref_kind = 'stock_count' AND ref_id = $2`, [org.dataId, count.id])).toHaveLength(0);

    // A real shortage is still found: counted 6 against a live 8 takes 2 off.
    const second = await openCount(org.dataId, loc.id, org.userId);
    await saveCountLines(org.dataId, second.id, { lines: [{ product_id: a.id, counted_qty: 6 }] });
    await applyCount(org.dataId, second.id, org.userId);
    expect((await stockOf(a.id))?.stock_on_hand).toBe(6);
  });

  it("barcode, till category and quick key are set on the product and the till finds it by scanning", async () => {
    const { updateProduct, createProduct } = await import("@/lib/inventory/products");
    const { findByBarcode, searchPosProducts } = await import("@/lib/pos/catalog");
    const tea = await product("Green tea", 10, { barcode: "5012345678900", pos_category: "Drinks", pos_quick_key: true });
    expect(tea).toMatchObject({ barcode: "5012345678900", pos_category: "Drinks", pos_quick_key: true });
    expect((await findByBarcode(org.dataId, "5012345678900", null))?.id).toBe(tea.id);
    expect((await searchPosProducts(org.dataId, { category: "Drinks", quickOnly: true })).map((p) => p.id)).toContain(tea.id);
    // One barcode, one product.
    await expect(createProduct(org.dataId, { name: "Copy", sku: null, kind: "product", unit: "each", unit_price_minor: 1, cost_minor: 0, currency: "USD", tax_rate_bp: 0, track_stock: false, stock_on_hand: 0, reorder_point: 0, active: true, barcode: "5012345678900" })).rejects.toThrow(/already on "Green tea"/);
    const other = await product("Black tea", 1);
    await expect(updateProduct(org.dataId, other.id, { barcode: "5012345678900" })).rejects.toThrow(/already on/);
    await updateProduct(org.dataId, other.id, { barcode: "5012345678917" });
    expect((await findByBarcode(org.dataId, "5012345678917", null))?.id).toBe(other.id);
    // Clearing it frees the code.
    await updateProduct(org.dataId, tea.id, { barcode: null });
    expect(await findByBarcode(org.dataId, "5012345678900", null)).toBeNull();
  });
});
