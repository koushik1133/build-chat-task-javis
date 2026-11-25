/**
 * Manufacturing end-to-end: products (lot tracked) → BOM + cost roll-up → production order
 * → release refused on shortage (event) → receive the component via procurement (lot) →
 * release (reservations) → partial + full issue (lot picks) → operation (time entry, labour)
 * → partial and final completion (finished stock at actual cost, weighted-average re-cost,
 * output lots) → kit sold through the order stock path (components consumed, lot FEFO)
 * → lot traceability / recall → planner → asset depreciation run emits the ledger event
 * (idempotent) → maintenance reminder task → label PDF → 401/403.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, call, cleanupDataIds, createTestOrg, describeDb, expectEvent, req, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

interface Product { id: string; name: string; stock_on_hand: number; stock_reserved: number; cost_minor: number }
interface Bom { id: string; status: string; version: number; lines: Array<{ component_product_id: string; qty: number }> }
interface Consumption { product_id: string; qty_planned: number; qty_reserved: number; qty_issued: number; cost_minor: number }
interface Order { id: string; number: string; status: string; qty_planned: number; qty_completed: number; material_cost_minor: number; labour_cost_minor: number; cost_absorbed_minor: number; consumptions?: Consumption[] }
interface Lot { id: string; lot_code: string; product_id: string; qty_on_hand: number; source_kind: string | null }

describeDb("manufacturing flow", () => {
  let org: TestOrg;
  let widget: Product;
  let board: Product;
  let screw: Product;
  let giftSet: Product;
  let bom: Bom;
  let order: Order;
  let supplierId: string;
  let boardLot: Lot;
  let invoiceId: string;

  beforeAll(async () => {
    org = await createTestOrg("manufacturing");
    setScope(org);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  const product = async (json: Record<string, unknown>) => {
    const products = await import("@/app/api/products/route");
    return (await api<{ product: Product }>(products.POST, "/api/products", { json, expect: 201 })).body.product;
  };
  const getProduct = async (id: string) => (await sqlOne<{ stock_on_hand: number; stock_reserved: number; cost_minor: string }>(`SELECT stock_on_hand, stock_reserved, cost_minor FROM products WHERE id = $1`, [id]))!;

  it("sets up products, lot tracking and a supplier", async () => {
    const suppliers = await import("@/app/api/suppliers/route");
    supplierId = (await api<{ supplier: { id: string } }>(suppliers.POST, "/api/suppliers", { json: { name: "Timber Co", email: "orders@timber.test", currency: "USD" }, expect: 201 })).body.supplier.id;
    widget = await product({ name: "Widget", sku: "WID", track_stock: true, stock_on_hand: 0, cost_minor: 0, unit_price_minor: 5000 });
    board = await product({ name: "Board", sku: "BRD", track_stock: true, stock_on_hand: 0, cost_minor: 0, reorder_point: 0, preferred_supplier_id: supplierId });
    screw = await product({ name: "Screw", sku: "SCR", track_stock: true, stock_on_hand: 100, cost_minor: 5 });
    const flags = await import("@/app/api/manufacturing/products/[id]/route");
    await api(flags.PATCH, `/api/manufacturing/products/${board.id}`, { json: { tracking: "lot" }, params: { id: board.id }, expect: 200 });
    await api(flags.PATCH, `/api/manufacturing/products/${widget.id}`, { json: { tracking: "lot" }, params: { id: widget.id }, expect: 200 });
    await api(flags.PATCH, `/api/manufacturing/products/${widget.id}`, { json: { is_kit: true }, params: { id: widget.id }, expect: 400 });
  });

  it("creates and activates a BOM; rejects self-reference; rolls up cost", async () => {
    const boms = await import("@/app/api/manufacturing/boms/route");
    await api(boms.POST, "/api/manufacturing/boms", { json: { product_id: widget.id, lines: [{ component_product_id: widget.id, qty: 1 }] }, expect: 422 });
    await api(boms.POST, "/api/manufacturing/boms", { json: { product_id: widget.id, bogus: true }, expect: 400 });
    bom = (await api<{ bom: Bom }>(boms.POST, "/api/manufacturing/boms", {
      json: {
        product_id: widget.id,
        lines: [{ component_product_id: board.id, qty: 2 }, { component_product_id: screw.id, qty: 4 }],
        operations: [{ seq: 10, name: "Assemble", setup_min: 0, run_min_per_unit: 12, labour_rate_minor: 6000 }],
      },
      expect: 201,
    })).body.bom;
    expect(bom.status).toBe("draft");
    expect(bom.version).toBe(1);
    const action = await import("@/app/api/manufacturing/boms/[id]/[action]/route");
    bom = (await api<{ bom: Bom }>(action.POST, `/api/manufacturing/boms/${bom.id}/activate`, { params: { id: bom.id, action: "activate" }, expect: 200 })).body.bom;
    expect(bom.status).toBe("active");
    const cost = await api<{ rollup: { material_minor: number; labour_minor: number; unit_cost_minor: number } }>(action.GET, `/api/manufacturing/boms/${bom.id}/cost`, { params: { id: bom.id, action: "cost" }, expect: 200 });
    // boards cost 0 yet: 4 screws × 5 = 20; labour 12 min × 60/h = 1200
    expect(cost.body.rollup.material_minor).toBe(20);
    expect(cost.body.rollup.labour_minor).toBe(1200);
    expect(cost.body.rollup.unit_cost_minor).toBe(1220);
  });

  it("creates a production order and refuses to release it while boards are short", async () => {
    const orders = await import("@/app/api/manufacturing/orders/route");
    order = (await api<{ production_order: Order }>(orders.POST, "/api/manufacturing/orders", { json: { product_id: widget.id, qty_planned: 5 }, expect: 201 })).body.production_order;
    expect(order.number).toMatch(/^MO-\d{6}$/);
    const need = Object.fromEntries((order.consumptions ?? []).map((c) => [c.product_id, c.qty_planned]));
    expect(need).toEqual({ [board.id]: 10, [screw.id]: 20 });
    const action = await import("@/app/api/manufacturing/orders/[id]/[action]/route");
    const r = await api<{ error: string; shortages: Array<{ product_id: string; short: number; purchase: { qty: number; supplier_id: string } | null }> }>(action.POST, `/api/manufacturing/orders/${order.id}/release`, { json: {}, params: { id: order.id, action: "release" }, expect: 409 });
    expect(r.body.error).toBe("shortage");
    expect(r.body.shortages).toEqual([expect.objectContaining({ product_id: board.id, short: 10, purchase: expect.objectContaining({ qty: 10, supplier_id: supplierId }) })]);
    const evt = await expectEvent(org.dataId, "production.shortage", order.id);
    expect(evt.data).toContain(board.id);
    const list = await api<{ production_orders: Array<{ id: string; shortage_count: number }> }>(orders.GET, "/api/manufacturing/orders", { query: { open: "1" }, expect: 200 });
    expect(list.body.production_orders.find((o) => o.id === order.id)?.shortage_count).toBe(1);
  });

  it("receives boards through procurement into a lot, then releases and reserves", async () => {
    const pos = await import("@/app/api/purchase-orders/route");
    const po = (await api<{ purchase_order: { id: string } }>(pos.POST, "/api/purchase-orders", { json: { supplier_id: supplierId, items: [{ description: "Board", qty: 10, unit_minor: 300, tax_rate_bp: 0, product_id: board.id }] }, expect: 201 })).body.purchase_order;
    const send = await import("@/app/api/purchase-orders/[id]/send/route");
    await api(send.POST, `/api/purchase-orders/${po.id}/send`, { json: {}, params: { id: po.id }, expect: 200 });
    const receive = await import("@/app/api/purchase-orders/[id]/receive/route");
    await api(receive.POST, `/api/purchase-orders/${po.id}/receive`, { json: { lines: [{ product_id: board.id, qty: 10, lot_code: "BRD-A", expires_at: "2027-06-01T00:00:00Z" }] }, params: { id: po.id }, expect: 200 });
    expect(Number((await getProduct(board.id)).cost_minor)).toBe(300);
    const lots = await import("@/app/api/manufacturing/lots/route");
    const l = await api<{ lots: Lot[] }>(lots.GET, "/api/manufacturing/lots", { query: { product: board.id }, expect: 200 });
    expect(l.body.lots).toHaveLength(1);
    boardLot = l.body.lots[0];
    expect(boardLot).toMatchObject({ lot_code: "BRD-A", qty_on_hand: 10, source_kind: "purchase_order" });

    const action = await import("@/app/api/manufacturing/orders/[id]/[action]/route");
    const rel = await api<{ production_order: Order; reserved: Array<{ product_id: string; qty: number }> }>(action.POST, `/api/manufacturing/orders/${order.id}/release`, { json: {}, params: { id: order.id, action: "release" }, expect: 200 });
    expect(rel.body.production_order.status).toBe("released");
    expect((await getProduct(board.id)).stock_reserved).toBe(10);
    expect((await getProduct(screw.id)).stock_reserved).toBe(20);
    await expectEvent(org.dataId, "production.released", order.id);
    // Double release is refused.
    await api(action.POST, `/api/manufacturing/orders/${order.id}/release`, { json: {}, params: { id: order.id, action: "release" }, expect: 409 });
  });

  it("issues materials partially then fully (reservation cleared, cost at issue, lot picked)", async () => {
    const action = await import("@/app/api/manufacturing/orders/[id]/[action]/route");
    const first = await api<{ production_order: Order }>(action.POST, `/api/manufacturing/orders/${order.id}/issue`, { json: { lines: [{ product_id: board.id, qty: 4 }] }, params: { id: order.id, action: "issue" }, expect: 200 });
    expect(first.body.production_order.status).toBe("in_progress");
    expect(await getProduct(board.id)).toMatchObject({ stock_on_hand: 6, stock_reserved: 6 });
    const rest = await api<{ production_order: Order }>(action.POST, `/api/manufacturing/orders/${order.id}/issue`, { json: {}, params: { id: order.id, action: "issue" }, expect: 200 });
    expect(await getProduct(board.id)).toMatchObject({ stock_on_hand: 0, stock_reserved: 0 });
    expect(await getProduct(screw.id)).toMatchObject({ stock_on_hand: 80, stock_reserved: 0 });
    expect(rest.body.production_order.material_cost_minor).toBe(10 * 300 + 20 * 5);
    const lot = await sqlOne<{ qty_on_hand: number }>(`SELECT qty_on_hand FROM stock_lots WHERE id = $1`, [boardLot.id]);
    expect(lot?.qty_on_hand).toBe(0);
  });

  it("logs an operation as a time entry and labour cost", async () => {
    const action = await import("@/app/api/manufacturing/orders/[id]/[action]/route");
    const r = await api<{ production_order: Order }>(action.POST, `/api/manufacturing/orders/${order.id}/operation`, { json: { seq: 10, minutes: 60, qty_good: 5 }, params: { id: order.id, action: "operation" }, expect: 201 });
    expect(r.body.production_order.labour_cost_minor).toBe(6000);
    const te = await sql<{ minutes: number; rate_minor: string }>(`SELECT minutes, rate_minor FROM time_entries WHERE user_id = $1 AND ref_kind = 'production_order' AND ref_id = $2`, [org.dataId, order.id]);
    expect(te).toEqual([{ minutes: 60, rate_minor: "6000" }]);
  });

  it("completes partially then finally: finished stock at actual cost, weighted-average re-cost, output lots", async () => {
    const action = await import("@/app/api/manufacturing/orders/[id]/[action]/route");
    // Total actual = 3100 material + 6000 labour = 9100 for 5 units → 1820 each.
    const p1 = await api<{ production_order: Order; unit_cost_minor: number; final: boolean; lot_ids: string[] }>(action.POST, `/api/manufacturing/orders/${order.id}/complete`, { json: { qty_good: 2, lot_code: "WID-1" }, params: { id: order.id, action: "complete" }, expect: 200 });
    expect(p1.body.final).toBe(false);
    expect(p1.body.unit_cost_minor).toBe(1820);
    expect(p1.body.lot_ids).toHaveLength(1);
    expect(p1.body.production_order.qty_completed).toBe(2);
    expect(await getProduct(widget.id)).toMatchObject({ stock_on_hand: 2, cost_minor: "1820" });
    const p2 = await api<{ production_order: Order; unit_cost_minor: number; final: boolean }>(action.POST, `/api/manufacturing/orders/${order.id}/complete`, { json: { qty_good: 3, lot_code: "WID-2", expires_at: "2027-01-01T00:00:00Z" }, params: { id: order.id, action: "complete" }, expect: 200 });
    expect(p2.body.final).toBe(true);
    expect(p2.body.production_order.status).toBe("completed");
    expect(p2.body.production_order.cost_absorbed_minor).toBe(9100);
    expect(await getProduct(widget.id)).toMatchObject({ stock_on_hand: 5, cost_minor: "1820" });
    await expectEvent(org.dataId, "production.completed", order.id);
    await api(action.POST, `/api/manufacturing/orders/${order.id}/complete`, { json: { qty_good: 1 }, params: { id: order.id, action: "complete" }, expect: 409 });
    const v = await api<{ variance: { material: { variance: number }; labour: { planned: number; actual: number }; yield: { actual_pct: number } } }>(action.GET, `/api/manufacturing/orders/${order.id}/variance`, { params: { id: order.id, action: "variance" }, expect: 200 });
    expect(v.body.variance.labour).toMatchObject({ planned: 6000, actual: 6000 });
    expect(v.body.variance.yield.actual_pct).toBe(100);
  });

  it("sells a kit through the order stock path: components consumed (FEFO lot), kit stock untouched", async () => {
    giftSet = await product({ name: "Gift set", sku: "GIFT", track_stock: false, unit_price_minor: 9000 });
    const flags = await import("@/app/api/manufacturing/products/[id]/route");
    await api(flags.PATCH, `/api/manufacturing/products/${giftSet.id}`, { json: { is_kit: true }, params: { id: giftSet.id }, expect: 200 });
    const boms = await import("@/app/api/manufacturing/boms/route");
    const kitBom = (await api<{ bom: Bom }>(boms.POST, "/api/manufacturing/boms", { json: { product_id: giftSet.id, kind: "phantom", lines: [{ component_product_id: widget.id, qty: 1 }, { component_product_id: screw.id, qty: 2 }] }, expect: 201 })).body.bom;
    const action = await import("@/app/api/manufacturing/boms/[id]/[action]/route");
    await api(action.POST, `/api/manufacturing/boms/${kitBom.id}/activate`, { params: { id: kitBom.id, action: "activate" }, expect: 200 });
    const info = await api<{ product: { kit_available: number } }>(flags.GET, `/api/manufacturing/products/${giftSet.id}`, { params: { id: giftSet.id }, expect: 200 });
    expect(info.body.product.kit_available).toBe(5);

    const contacts = await import("@/app/api/crm/contacts/route");
    const contact = (await api<{ contact: { id: string } }>(contacts.POST, "/api/crm/contacts", { json: { full_name: "Recall Customer", email: "recall@example.test" }, expect: 201 })).body.contact;
    const invoices = await import("@/app/api/invoices/route");
    const items = [{ description: "Gift set", qty: 2, unit_minor: 9000, tax_rate_bp: 0, product_id: giftSet.id }];
    invoiceId = (await api<{ invoice: { id: string } }>(invoices.POST, "/api/invoices", { json: { contact_id: contact.id, currency: "USD", items }, expect: 201 })).body.invoice.id;

    const stock = await import("@/lib/inventory/stock");
    const orderId = `ord-${invoiceId}`;
    const reserved = await stock.reserveForOrder(org.dataId, orderId, items);
    expect(reserved.reserved.sort((a, b) => a.product_id.localeCompare(b.product_id))).toEqual([{ product_id: screw.id, qty: 4 }, { product_id: widget.id, qty: 2 }].sort((a, b) => a.product_id.localeCompare(b.product_id)));
    expect((await getProduct(widget.id)).stock_reserved).toBe(2);
    await stock.consumeForOrder(org.dataId, orderId, invoiceId, items);
    expect(await getProduct(widget.id)).toMatchObject({ stock_on_hand: 3, stock_reserved: 0 });
    expect(await getProduct(screw.id)).toMatchObject({ stock_on_hand: 76, stock_reserved: 0 });
    expect((await getProduct(giftSet.id)).stock_on_hand).toBe(0);
    // FEFO: WID-2 expires (2027-01-01) and WID-1 does not → both widgets come from WID-2.
    const lots = await sql<{ lot_code: string; qty_on_hand: number }>(`SELECT lot_code, qty_on_hand FROM stock_lots WHERE user_id = $1 AND product_id = $2 ORDER BY lot_code`, [org.dataId, widget.id]);
    expect(lots).toEqual([{ lot_code: "WID-1", qty_on_hand: 2 }, { lot_code: "WID-2", qty_on_hand: 1 }]);
    // Idempotent per invoice.
    await stock.consumeForOrder(org.dataId, orderId, invoiceId, items);
    expect((await getProduct(widget.id)).stock_on_hand).toBe(3);
    // A plain product on the same path is unaffected by the kit hook.
    await stock.consumeForInvoice(org.dataId, `${invoiceId}-plain`, [{ description: "Screw", qty: 1, unit_minor: 10, tax_rate_bp: 0, product_id: screw.id }]);
    expect((await getProduct(screw.id)).stock_on_hand).toBe(75);
  });

  it("traces a component lot to the production order, the finished lots and the customer (recall)", async () => {
    const trace = await import("@/app/api/manufacturing/lots/[id]/trace/route");
    const r = await api<{ trace: { where_from: { source_kind: string; supplier_name: string }; where_used: { production_orders: Array<{ production_order_id: string; qty: number; lots: Array<{ lot_code: string }> }>; sales: Array<{ invoice_id: string; via_lot_code: string; qty: number }> }; recall: Array<{ customer_email: string; qty: number }> } }>(
      trace.GET, `/api/manufacturing/lots/BRD-A/trace`, { params: { id: "BRD-A" }, expect: 200 }
    );
    expect(r.body.trace.where_from).toMatchObject({ source_kind: "purchase_order", supplier_name: "Timber Co" });
    expect(r.body.trace.where_used.production_orders).toEqual([expect.objectContaining({ production_order_id: order.id, qty: 10 })]);
    expect(r.body.trace.where_used.production_orders[0].lots.map((l) => l.lot_code).sort()).toEqual(["WID-1", "WID-2"]);
    expect(r.body.trace.where_used.sales).toEqual([expect.objectContaining({ invoice_id: invoiceId, via_lot_code: "WID-2", qty: 2 })]);
    expect(r.body.trace.recall).toEqual([expect.objectContaining({ customer_email: "recall@example.test", qty: 2 })]);
    await api(trace.GET, `/api/manufacturing/lots/NOPE/trace`, { params: { id: "NOPE" }, expect: 404 });
  });

  it("plans production and purchases from demand and creates them in one click", async () => {
    const planner = await import("@/app/api/manufacturing/planner/route");
    const plan = await api<{ plan: { production: Array<{ product_id: string; qty: number }>; purchases: Array<{ product_id: string; qty: number; supplier_id: string }> } }>(planner.POST, "/api/manufacturing/planner", { json: { demand: [{ product_id: widget.id, qty: 5 }] }, expect: 200 });
    expect(plan.body.plan.production).toEqual([expect.objectContaining({ product_id: widget.id, qty: 2 })]);
    expect(plan.body.plan.purchases).toEqual([expect.objectContaining({ product_id: board.id, qty: 4, supplier_id: supplierId })]);
    const apply = await import("@/app/api/manufacturing/planner/apply/route");
    const out = await api<{ production_orders: Array<{ source_kind: string; qty_planned: number }>; purchase_orders: Array<{ status: string }> }>(apply.POST, "/api/manufacturing/planner/apply", { json: { production: plan.body.plan.production.map((p) => ({ product_id: p.product_id, qty: p.qty })), purchases: plan.body.plan.purchases.map((p) => ({ product_id: p.product_id, qty: p.qty })) }, expect: 201 });
    expect(out.body.production_orders).toEqual([expect.objectContaining({ source_kind: "planner", qty_planned: 2 })]);
    expect(out.body.purchase_orders).toEqual([expect.objectContaining({ status: "draft" })]);
  });

  it("cancelling a released order releases its reservations", async () => {
    const orders = await import("@/app/api/manufacturing/orders/route");
    const o = (await api<{ production_order: Order }>(orders.POST, "/api/manufacturing/orders", { json: { product_id: widget.id, qty_planned: 1 }, expect: 201 })).body.production_order;
    const action = await import("@/app/api/manufacturing/orders/[id]/[action]/route");
    await api(action.POST, `/api/manufacturing/orders/${o.id}/release`, { json: { allow_shortage: true }, params: { id: o.id, action: "release" }, expect: 200 });
    expect((await getProduct(screw.id)).stock_reserved).toBe(4);
    await api(action.POST, `/api/manufacturing/orders/${o.id}/cancel`, { json: {}, params: { id: o.id, action: "cancel" }, expect: 200 });
    expect((await getProduct(screw.id)).stock_reserved).toBe(0);
  });

  it("registers an asset, runs depreciation (event payload, idempotent), reminders and labels", async () => {
    const assets = await import("@/app/api/assets/route");
    const a = (await api<{ asset: { id: string; code: string; book_value_minor: number } }>(assets.POST, "/api/assets", { json: { name: "CNC router", category: "Machinery", serial_number: "SN-1", purchase_date: "2026-01-01", cost_minor: 120_000, salvage_minor: 0, useful_life_months: 12 }, expect: 201 })).body.asset;
    expect(a.code).toMatch(/^AST-\d{5}$/);
    await api(assets.POST, "/api/assets", { json: { name: "Bad", purchase_date: "2026-01-01", cost_minor: 10, salvage_minor: 20 }, expect: 400 });
    const depr = await import("@/app/api/assets/depreciation/route");
    const run = await api<{ posted: Array<{ asset_id: string; amount_minor: number; accumulated_minor: number }> }>(depr.POST, "/api/assets/depreciation", { json: { period_key: "2026-03" }, expect: 200 });
    expect(run.body.posted).toEqual([{ asset_id: a.id, period_key: "2026-03", amount_minor: 10_000, currency: "USD", accumulated_minor: 30_000 }]);
    const evt = await expectEvent(org.dataId, "asset.depreciation_posted", a.id);
    expect(JSON.parse(evt.data ?? "{}")).toMatchObject({ asset_id: a.id, period_key: "2026-03", amount_minor: 10_000, currency: "USD", accumulated_minor: 30_000 });
    const again = await api<{ posted: unknown[] }>(depr.POST, "/api/assets/depreciation", { json: { period_key: "2026-03" }, expect: 200 });
    expect(again.body.posted).toEqual([]);

    const act = await import("@/app/api/assets/[id]/[action]/route");
    await api(act.POST, `/api/assets/${a.id}/maintenance`, { json: { kind: "preventive", title: "Lubricate spindle", due_at: new Date(Date.now() + 86_400_000).toISOString(), interval_days: 30 }, params: { id: a.id, action: "maintenance" }, expect: 201 });
    const { runMaintenanceReminders } = await import("@/lib/assets/assets");
    const rem = await runMaintenanceReminders(org.dataId);
    expect(rem.created).toEqual([expect.objectContaining({ ref_kind: "task" })]);
    expect((await runMaintenanceReminders(org.dataId)).created).toEqual([]);
    const task = await sqlOne<{ title: string }>(`SELECT title FROM tasks WHERE id::text = $1`, [rem.created[0].ref_id]);
    expect(task?.title).toContain("Lubricate spindle");

    const label = await call(act.GET, req(`/api/assets/${a.id}/label`), { id: a.id, action: "label" }, 200);
    expect(label.text.startsWith("%PDF")).toBe(true);
    const sched = await api<{ schedule: Array<{ period_key: string; posted: boolean }> }>(act.GET, `/api/assets/${a.id}/schedule`, { params: { id: a.id, action: "schedule" }, expect: 200 });
    expect(sched.body.schedule).toHaveLength(12);
    expect(sched.body.schedule.find((s) => s.period_key === "2026-03")?.posted).toBe(true);
    const dispose = await api<{ gain_minor: number; book_value_minor: number }>(act.POST, `/api/assets/${a.id}/dispose`, { json: { disposed_at: "2026-06-30T12:00:00Z", proceeds_minor: 70_000 }, params: { id: a.id, action: "dispose" }, expect: 200 });
    expect(dispose.body).toMatchObject({ book_value_minor: 60_000, gain_minor: 10_000 });
  });

  it("enforces auth: 401 signed out, 403 for a viewer writing", async () => {
    const orders = await import("@/app/api/manufacturing/orders/route");
    setScope(null);
    await api(orders.GET, "/api/manufacturing/orders", { expect: 401 });
    setScope(org, { role: "viewer" });
    await api(orders.POST, "/api/manufacturing/orders", { json: { product_id: widget.id, qty_planned: 1 }, expect: 403 });
    await api(orders.GET, "/api/manufacturing/orders", { expect: 200 });
    setScope(org);
  });
});
