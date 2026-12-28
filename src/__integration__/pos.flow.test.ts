/**
 * Point of sale end to end: register at a non-default location → open session
 * (second open 409) → staff PIN switch + lockout → barcode lookup → sale with
 * voucher + loyalty earn, split card/cash with change → stock decremented at the
 * register's location only → unified order (channel pos) + events → duplicate
 * client_uuid replays the same sale → receipt PDF / email / public link →
 * oversell blocked → manager-approved override paid by gift card + terminal,
 * then voided (stock + card restored) → partial refund with restock (card first,
 * cash from the drawer) → pay-out → X report → close with variance (alert) →
 * Z report totals → 401 / 403.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, expectEvent, parseJson, setScope, sql, sqlOne, waitForRows, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

interface Sale {
  id: string;
  number: string;
  status: string;
  order_id: string;
  total_minor: number;
  tax_minor: number;
  discount_minor: number;
  change_minor: number;
  refunded_minor: number;
  items: Array<{ stock_consumed: number; refunded_qty: number }>;
  payments: Array<{ method: string; amount_minor: number; tendered_minor: number; change_minor: number; refunded_minor: number }>;
  discounts: { earned_points: number; vouchers: Array<{ code: string }> } | null;
}

describeDb("point of sale flow", () => {
  let org: TestOrg;
  let product: { id: string };
  let locA: { id: string };
  let locB: { id: string };
  let contactId: string;
  let registerId: string;
  let sessionId: string;
  let sale: Sale;
  let cashierToken: string;
  const cashierId = randomUUID();
  const managerId = randomUUID();
  const saleUuid = randomUUID();

  const levelAt = async (loc: string) => Number((await sqlOne<{ on_hand: number }>(`SELECT on_hand FROM stock_levels WHERE user_id = $1 AND product_id = $2 AND location_id = $3`, [org.dataId, product.id, loc]))?.on_hand ?? 0);

  beforeAll(async () => {
    org = await createTestOrg("pos");
    setScope(org);
    const { createProduct } = await import("@/lib/inventory/products");
    product = await createProduct(org.dataId, { name: "Flat white beans", sku: "BEAN-1", kind: "product", unit: "each", unit_price_minor: 1000, cost_minor: 400, currency: "USD", tax_rate_bp: 1000, track_stock: true, stock_on_hand: 10, reorder_point: 0, active: true });
    const { createLocation } = await import("@/lib/inventory/locations");
    locA = await createLocation(org.dataId, { name: "Warehouse", kind: "warehouse" });
    locB = await createLocation(org.dataId, { name: "High St shop", kind: "store" });
    const { adjustStock } = await import("@/lib/inventory/stock");
    await adjustStock(org.dataId, product.id, { kind: "receive", qty: 6, location_id: locB.id });
    const { updateProgram } = await import("@/lib/engagement/loyalty");
    await updateProgram(org.dataId, { enabled: true, earn_points: 1, per_minor: 100, redeem_value_minor_per_point: 1, min_redeem_points: 100, max_redeem_pct_bp: 5000, tiers: [] });
    const { createVoucher } = await import("@/lib/engagement/vouchers");
    await createVoucher(org.dataId, { code: "SAVE10", name: "Ten off", kind: "percent", value: 1000, currency: null });
    contactId = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, tags, lifecycle) VALUES ($1, $2, 'general', 'Pat Buyer', 'pat-pos@example.test', '[]', 'customer')`, [contactId, org.dataId]);
    await sql(`INSERT INTO staff_profiles (id, user_id, display_name) VALUES ($1, $2, 'Casey Cashier'), ($3, $2, 'Morgan Manager')`, [cashierId, org.dataId, managerId]);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  it("creates a register at the shop location and opens one session (second open is 409)", async () => {
    const r = await import("@/app/api/pos/registers/route");
    const created = await api<{ register: { id: string; location_id: string } }>(r.POST, "/api/pos/registers", {
      json: { name: "Front till", location_id: locB.id, receipt_header: "1 High St", receipt_footer: "Thanks for visiting", settings: { variance_alert_minor: 50, void_approval_minor: 5000, discount_approval_pct: 20, oversell: "block" } },
      expect: 201,
    });
    registerId = created.body.register.id;
    expect(created.body.register.location_id).toBe(locB.id);
    const s = await import("@/app/api/pos/sessions/route");
    const opened = await api<{ session: { id: string; status: string } }>(s.POST, "/api/pos/sessions", { json: { register_id: registerId, opening_float_minor: 10000 }, expect: 201 });
    sessionId = opened.body.session.id;
    const dup = await api<{ error: string; session_id: string }>(s.POST, "/api/pos/sessions", { json: { register_id: registerId, opening_float_minor: 5 }, expect: 409 });
    expect(dup.body.session_id).toBe(sessionId);
    const cur = await import("@/app/api/pos/sessions/current/route");
    const c = await api<{ session: { id: string }; drawer: { expected_cash_minor: number } }>(cur.GET, "/api/pos/sessions/current", { query: { register_id: registerId }, expect: 200 });
    expect(c.body.session.id).toBe(sessionId);
    expect(c.body.drawer.expected_cash_minor).toBe(10000);
  });

  it("sets staff PINs, switches cashier by PIN and locks after five wrong guesses", async () => {
    const pin = await import("@/app/api/pos/staff/[id]/pin/route");
    await api(pin.PUT, `/api/pos/staff/${cashierId}/pin`, { method: "PUT", json: { pin: "2468" }, params: { id: cashierId }, expect: 200 });
    await api(pin.PUT, `/api/pos/staff/${managerId}/pin`, { method: "PUT", json: { pin: "1357", manager: true }, params: { id: managerId }, expect: 200 });
    const stored = await sqlOne<{ pos_pin_hash: string }>(`SELECT pos_pin_hash FROM staff_profiles WHERE id = $1`, [cashierId]);
    expect(stored?.pos_pin_hash).toMatch(/^scrypt\$/);
    expect(stored?.pos_pin_hash).not.toContain("2468");

    const sp = await import("@/app/api/pos/staff-pin/route");
    const ok = await api<{ token: string; staff: { name: string; manager: boolean } }>(sp.POST, "/api/pos/staff-pin", { json: { staff_id: cashierId, pin: "2468" }, expect: 200 });
    expect(ok.body.staff).toMatchObject({ name: "Casey Cashier", manager: false });
    cashierToken = ok.body.token;

    for (let i = 0; i < 4; i++) await api(sp.POST, "/api/pos/staff-pin", { json: { staff_id: managerId, pin: "0000" }, expect: 403 });
    const locked = await api<{ error: string }>(sp.POST, "/api/pos/staff-pin", { json: { staff_id: managerId, pin: "0000" }, expect: 429 });
    expect(locked.body.error).toBe("locked");
    // Even the right PIN is refused while locked; unlock for the rest of the flow.
    await api(sp.POST, "/api/pos/staff-pin", { json: { staff_id: managerId, pin: "1357" }, expect: 429 });
    await sql(`UPDATE staff_profiles SET pos_pin_locked_until = NULL, pos_pin_failed = 0 WHERE id = $1`, [managerId]);
  });

  it("finds the product by barcode with availability at the register's location", async () => {
    const pp = await import("@/app/api/pos/products/[id]/route");
    await api(pp.PATCH, `/api/pos/products/${product.id}`, { method: "PATCH", json: { barcode: "5012345678900", pos_quick_key: true, pos_category: "Coffee" }, params: { id: product.id }, expect: 200 });
    const p = await import("@/app/api/pos/products/route");
    const hit = await api<{ product: { id: string; available: number; quick_key: boolean } }>(p.GET, "/api/pos/products", { query: { barcode: "5012345678900", register_id: registerId }, expect: 200 });
    expect(hit.body.product).toMatchObject({ id: product.id, available: 6, quick_key: true });
    await api(p.GET, "/api/pos/products", { query: { barcode: "nope" }, expect: 404 });
    const grid = await api<{ products: Array<{ id: string }>; categories: string[] }>(p.GET, "/api/pos/products", { query: { q: "flat", register_id: registerId }, expect: 200 });
    expect(grid.body.products.map((x) => x.id)).toContain(product.id);
    expect(grid.body.categories).toContain("Coffee");
  });

  it("completes a sale with a voucher, loyalty earn and split card + cash", async () => {
    const quote = await import("@/app/api/pos/sales/quote/route");
    const lines = [{ product_id: product.id, qty: 2 }];
    const q = await api<{ totals: { subtotal_minor: number; discount_minor: number; tax_minor: number; total_minor: number } }>(quote.POST, "/api/pos/sales/quote", { json: { register_id: registerId, lines, contact_id: contactId, voucher_codes: ["save10"] }, expect: 200 });
    expect(q.body.totals).toMatchObject({ subtotal_minor: 2000, discount_minor: 200, tax_minor: 180, total_minor: 1980 });

    const s = await import("@/app/api/pos/sales/route");
    const res = await api<{ sale: Sale; duplicate: boolean }>(s.POST, "/api/pos/sales", {
      json: { client_uuid: saleUuid, register_id: registerId, lines, contact_id: contactId, voucher_codes: ["SAVE10"], staff_token: cashierToken, tenders: [{ method: "card", amount_minor: 500 }, { method: "cash", amount_minor: 1500 }] },
      expect: 201,
    });
    sale = res.body.sale;
    expect(res.body.duplicate).toBe(false);
    expect(sale).toMatchObject({ status: "completed", total_minor: 1980, tax_minor: 180, discount_minor: 200, change_minor: 20 });
    expect(sale.number).toMatch(/^POS-\d{6}$/);
    expect(sale.payments.map((p) => [p.method, p.amount_minor, p.change_minor])).toEqual([["card", 500, 0], ["cash", 1480, 20]]);
    expect(sale.discounts?.vouchers.map((v) => v.code)).toEqual(["SAVE10"]);
    expect(sale.discounts?.earned_points).toBe(18);

    // Stock left the shop, not the warehouse.
    expect(await levelAt(locB.id)).toBe(4);
    expect(await levelAt(locA.id)).toBe(10);
    // Unified order + engagement + events.
    const order = await sqlOne<{ channel: string; status: string; total_minor: string; contact_id: string }>(`SELECT channel, status, total_minor, contact_id FROM orders WHERE id = $1`, [sale.order_id]);
    expect(order).toMatchObject({ channel: "pos", status: "fulfilled", contact_id: contactId });
    expect(Number(order?.total_minor)).toBe(1980);
    expect(await sqlOne(`SELECT id FROM voucher_redemptions WHERE user_id = $1 AND entity_kind = 'order' AND entity_id = $2`, [org.dataId, sale.order_id])).not.toBeNull();
    const acct = await sqlOne<{ balance: number }>(`SELECT balance FROM loyalty_accounts WHERE user_id = $1 AND contact_id = $2`, [org.dataId, contactId]);
    expect(Number(acct?.balance)).toBe(18);
    const evt = await expectEvent(org.dataId, "pos.sale_completed", sale.id);
    expect(parseJson(evt.data)).toMatchObject({ total_minor: 1980, channel: "pos" });
    await expectEvent(org.dataId, "order.paid", sale.order_id);
    expect((await sqlOne<{ staff_id: string }>(`SELECT staff_id FROM pos_sales WHERE id = $1`, [sale.id]))?.staff_id).toBe(cashierId);
  });

  it("replaying the same client_uuid returns the same sale and moves nothing", async () => {
    const s = await import("@/app/api/pos/sales/route");
    const again = await api<{ sale: Sale; duplicate: boolean }>(s.POST, "/api/pos/sales", {
      json: { client_uuid: saleUuid, register_id: registerId, lines: [{ product_id: product.id, qty: 2 }], tenders: [{ method: "cash", amount_minor: 5000 }], offline_at: new Date().toISOString() },
      expect: 200,
    });
    expect(again.body.duplicate).toBe(true);
    expect(again.body.sale.id).toBe(sale.id);
    expect(await levelAt(locB.id)).toBe(4);
    expect((await sql(`SELECT id FROM pos_sales WHERE user_id = $1 AND client_uuid = $2`, [org.dataId, saleUuid])).length).toBe(1);
  });

  it("receipt: 80 mm PDF, email through the outbox, public link", async () => {
    const r = await import("@/app/api/pos/sales/[id]/receipt/route");
    const pdf = await api<string>(r.GET, `/api/pos/sales/${sale.id}/receipt`, { params: { id: sale.id }, expect: 200 });
    expect(pdf.res.headers.get("content-type")).toBe("application/pdf");
    expect(String(pdf.body).startsWith("%PDF-")).toBe(true);
    const e = await import("@/app/api/pos/sales/[id]/receipt/email/route");
    const sent = await api<{ outbox_id: string; to: string; url: string }>(e.POST, `/api/pos/sales/${sale.id}/receipt/email`, { json: { channel: "email" }, params: { id: sale.id }, expect: 202 });
    expect(sent.body.to).toBe("pat-pos@example.test");
    const row = await sqlOne<{ subject: string; body: string }>(`SELECT subject, body FROM notification_outbox WHERE id = $1`, [sent.body.outbox_id]);
    expect(row?.subject).toContain(sale.number);
    expect(row?.body).toContain("TOTAL");
    const token = sent.body.url.split("/").pop() as string;
    const pub = await import("@/app/api/p/receipt/[token]/route");
    const p = await api<string>(pub.GET, `/api/p/receipt/${token}`, { params: { token }, expect: 200 });
    expect(String(p.body).startsWith("%PDF-")).toBe(true);
    await api(pub.GET, "/api/p/receipt/bogus", { params: { token: "bogus" }, expect: 404 });
  });

  it("blocks an oversell at the register's location and writes nothing", async () => {
    const s = await import("@/app/api/pos/sales/route");
    const u = randomUUID();
    const res = await api<{ error: string; available: number }>(s.POST, "/api/pos/sales", { json: { client_uuid: u, register_id: registerId, lines: [{ product_id: product.id, qty: 5 }], tenders: [{ method: "cash", amount_minor: 100_000 }] }, expect: 409 });
    expect(res.body).toMatchObject({ error: "insufficient_stock", available: 4 });
    expect(await levelAt(locB.id)).toBe(4);
    expect(await sqlOne(`SELECT id FROM pos_sales WHERE user_id = $1 AND client_uuid = $2`, [org.dataId, u])).toBeNull();
  });

  it("price override needs a manager; paid by gift card + terminal; void restores stock and the card", async () => {
    const { issueGiftCard } = await import("@/lib/engagement/giftcards");
    const card = await issueGiftCard(org.dataId, { amountMinor: 300, currency: "USD", issuedVia: "manual" });
    const s = await import("@/app/api/pos/sales/route");
    const body = { register_id: registerId, lines: [{ product_id: product.id, qty: 1, override_minor: 800 }], staff_token: cashierToken, tenders: [{ method: "gift_card", amount_minor: 300, code: card.code as string }, { method: "external", amount_minor: 580, reference: "AUTH-991" }] };
    const denied = await api<{ error: string; reasons: string[] }>(s.POST, "/api/pos/sales", { json: { ...body, client_uuid: randomUUID() }, expect: 403 });
    expect(denied.body).toMatchObject({ error: "approval_required", reasons: ["price_override"] });
    const ok = await api<{ sale: Sale }>(s.POST, "/api/pos/sales", { json: { ...body, client_uuid: randomUUID(), approval: { staff_id: managerId, pin: "1357" } }, expect: 201 });
    expect(ok.body.sale.total_minor).toBe(880);
    expect(await levelAt(locB.id)).toBe(3);
    expect(Number((await sqlOne<{ balance_minor: number }>(`SELECT balance_minor FROM gift_cards WHERE id = $1`, [card.card.id]))?.balance_minor)).toBe(0);

    const v = await import("@/app/api/pos/sales/[id]/void/route");
    const voided = await api<{ sale: Sale }>(v.POST, `/api/pos/sales/${ok.body.sale.id}/void`, { json: { reason: "Rang up wrong" }, params: { id: ok.body.sale.id }, expect: 200 });
    expect(voided.body.sale.status).toBe("voided");
    expect(await levelAt(locB.id)).toBe(4);
    expect(Number((await sqlOne<{ balance_minor: number }>(`SELECT balance_minor FROM gift_cards WHERE id = $1`, [card.card.id]))?.balance_minor)).toBe(300);
    expect((await sqlOne<{ status: string }>(`SELECT status FROM orders WHERE id = $1`, [ok.body.sale.order_id]))?.status).toBe("cancelled");
  });

  it("partial refund with restock: card first, the rest in cash from the drawer", async () => {
    const r = await import("@/app/api/pos/sales/[id]/refund/route");
    const res = await api<{ sale: Sale; refund: { amount_minor: number; cash_minor: number; tenders: Array<{ method: string; amount_minor: number }> } }>(r.POST, `/api/pos/sales/${sale.id}/refund`, {
      json: { lines: [{ line: 0, qty: 1 }], restock: true, reason: "Changed mind" },
      params: { id: sale.id },
      expect: 201,
    });
    expect(res.body.refund).toMatchObject({ amount_minor: 990, cash_minor: 490 });
    expect(res.body.refund.tenders.map((t) => [t.method, t.amount_minor])).toEqual([["card", 500], ["cash", 490]]);
    expect(res.body.sale).toMatchObject({ status: "partially_refunded", refunded_minor: 990 });
    expect(res.body.sale.items[0].refunded_qty).toBe(1);
    expect(await levelAt(locB.id)).toBe(5);
    // Points earned on the refunded half are taken back.
    expect(Number((await sqlOne<{ balance: number }>(`SELECT balance FROM loyalty_accounts WHERE user_id = $1 AND contact_id = $2`, [org.dataId, contactId]))?.balance)).toBe(9);
    // Over-refunding the same line is refused.
    await api(r.POST, `/api/pos/sales/${sale.id}/refund`, { json: { lines: [{ line: 0, qty: 2 }] }, params: { id: sale.id }, expect: 400 });
  });

  it("pay-out, X report, close with a short drawer (alert) and a stable Z report", async () => {
    const m = await import("@/app/api/pos/sessions/[id]/movements/route");
    await api(m.POST, `/api/pos/sessions/${sessionId}/movements`, { json: { kind: "pay_out", amount_minor: 300, reason: "Milk" }, params: { id: sessionId }, expect: 201 });
    const rep = await import("@/app/api/pos/reports/[kind]/route");
    const x = await api<{ report: { cash: { expected_cash_minor: number } } }>(rep.GET, "/api/pos/reports/x", { query: { session_id: sessionId }, params: { kind: "x" }, expect: 200 });
    // float 10000 + cash sales 1480 − cash refund 490 − pay-out 300
    expect(x.body.report.cash.expected_cash_minor).toBe(10690);
    await api(rep.GET, "/api/pos/reports/z", { query: { session_id: sessionId }, params: { kind: "z" }, expect: 409 });

    const c = await import("@/app/api/pos/sessions/[id]/close/route");
    const closed = await api<{ session: { status: string; expected_cash_minor: number; variance_minor: number }; alert: boolean }>(c.POST, `/api/pos/sessions/${sessionId}/close`, { json: { counted_cash_minor: 10600, denominations: { "5000": 2, "500": 1, "100": 1 } }, params: { id: sessionId }, expect: 200 });
    expect(closed.body.session).toMatchObject({ status: "closed", expected_cash_minor: 10690, variance_minor: -90 });
    expect(closed.body.alert).toBe(true);
    await expectEvent(org.dataId, "pos.session_closed", sessionId);
    await expectEvent(org.dataId, "pos.cash_variance", sessionId);
    await waitForRows(`SELECT id FROM notification_outbox WHERE user_id = $1 AND channel = 'in_app' AND data LIKE '%pos_cash_variance%'`, [org.dataId]);
    await api(c.POST, `/api/pos/sessions/${sessionId}/close`, { json: { counted_cash_minor: 1 }, params: { id: sessionId }, expect: 409 });
    const m2 = await api(m.POST, `/api/pos/sessions/${sessionId}/movements`, { json: { kind: "pay_in", amount_minor: 5 }, params: { id: sessionId }, expect: 409 });
    expect(m2.status).toBe(409);

    const z = await api<{ report: { sales: { count: number; gross_minor: number; tax_minor: number; discount_minor: number; voided_count: number }; refunds: { amount_minor: number; cash_minor: number }; net_minor: number; tenders: Array<{ method: string; amount_minor: number; refunded_minor: number }>; tax: Array<{ tax_minor: number }>; staff: Array<{ name: string; count: number }>; session: { variance_minor: number } } }>(rep.GET, "/api/pos/reports/z", { query: { session_id: sessionId }, params: { kind: "z" }, expect: 200 });
    const zr = z.body.report;
    expect(zr.sales).toMatchObject({ count: 1, gross_minor: 1980, tax_minor: 180, discount_minor: 200, voided_count: 1 });
    expect(zr.refunds).toMatchObject({ amount_minor: 990, cash_minor: 490 });
    expect(zr.net_minor).toBe(990);
    const byMethod = Object.fromEntries(zr.tenders.map((t) => [t.method, [t.amount_minor, t.refunded_minor]]));
    expect(byMethod).toMatchObject({ cash: [1480, 490], card: [500, 500] });
    expect(zr.tax.reduce((s, t) => s + t.tax_minor, 0)).toBe(180);
    expect(zr.staff[0]).toMatchObject({ name: "Casey Cashier", count: 1 });
    expect(zr.session.variance_minor).toBe(-90);

    const sum = await api<{ summary: { count: number; gross_minor: number; refunded_minor: number } }>(rep.GET, "/api/pos/reports/summary", { query: { from: new Date(Date.now() - 3_600_000).toISOString() }, params: { kind: "summary" }, expect: 200 });
    expect(sum.body.summary).toMatchObject({ count: 1, gross_minor: 1980, refunded_minor: 990 });
  });

  it("v1 lists POS sales; selling after close needs a new session; 401 / 403", async () => {
    const s = await import("@/app/api/pos/sales/route");
    const list = await api<{ sales: Array<{ id: string }> }>(s.GET, "/api/pos/sales", { expect: 200 });
    expect(list.body.sales.map((x) => x.id)).toContain(sale.id);
    await api(s.POST, "/api/pos/sales", { json: { client_uuid: randomUUID(), register_id: registerId, lines: [{ name: "Cookie", unit_minor: 250, qty: 1 }], tenders: [{ method: "cash", amount_minor: 300 }] }, expect: 409 });
    setScope(org, { role: "viewer" });
    await api(s.POST, "/api/pos/sales", { json: { client_uuid: randomUUID(), register_id: registerId, lines: [{ name: "Cookie", unit_minor: 250, qty: 1 }], tenders: [] }, expect: 403 });
    await api(s.GET, "/api/pos/sales", { expect: 200 });
    setScope(null);
    await api(s.GET, "/api/pos/sales", { expect: 401 });
    setScope(org);
  });
});
