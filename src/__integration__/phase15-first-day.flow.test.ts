/**
 * First day, Home, imports and permissions, against a real database:
 *  - Home counts till sales (net of refunds, voids left out) in revenue and today's takings, and a shop with only till
 *    sales is not "empty"; Needs you lists new enquiries, low stock, bills due and unpaid shop orders.
 *  - A product import with quantities tracks stock and writes an opening stock movement; a contacts import joins first
 *    and last names and files the people as customers.
 *  - Staff (member, viewer) are refused the ledger, profit reports and bank lines; the owner can grant and take back
 *    access, and every change is in the audit log.
 *  - A website enquiry becomes one customer (a second click makes no second record), a draft quote and a booking.
 *
 *   DB_INTEGRATION=1 npx vitest run src/__integration__/phase15-first-day.flow.test.ts
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const NOW = new Date();
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const daysFromNow = (d: number) => new Date(NOW.getTime() + d * 86_400_000).toISOString();

describeDb("phase 15: first day, home, imports, permissions", () => {
  let org: TestOrg;
  beforeAll(async () => {
    org = await createTestOrg("phase15");
    setScope(org);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  async function sale(opts: { total: number; refunded?: number; status?: string; at?: string }) {
    await sql(
      `INSERT INTO pos_sales (id, user_id, register_id, client_uuid, status, total_minor, refunded_minor, currency, completed_at) VALUES ($1, $2, 'reg-1', $3, $4, $5, $6, 'USD', $7)`,
      [randomUUID(), org.dataId, randomUUID(), opts.status ?? "completed", opts.total, opts.refunded ?? 0, opts.at ?? new Date().toISOString()]
    );
  }

  it("Home: a shop that only rings up sales at the till shows revenue and today's takings, not an empty workspace", async () => {
    const { buildHomeSummary, isWorkspaceEmpty } = await import("@/lib/home/summary");
    expect(await isWorkspaceEmpty(org.dataId)).toBe(true);

    await sale({ total: 20_000, refunded: 5_000 }); // 150.00 after the refund
    await sale({ total: 9_999, status: "voided" }); // never counted
    await sale({ total: 4_000 }); // 40.00

    expect(await isWorkspaceEmpty(org.dataId)).toBe(false);
    const summary = await buildHomeSummary({ dataId: org.dataId, userId: org.userId, can: () => true });
    expect(summary.empty).toBe(false);
    const revenue = summary.kpis!.find((k) => k.key === "revenue")!;
    const takings = summary.kpis!.find((k) => k.key === "takings")!;
    expect(revenue.value).toContain("190.00");
    expect(takings.value).toContain("190.00");
  });

  it("Home: a till worker without billing still sees the takings, a role with neither sees no money", async () => {
    const { buildHomeSummary } = await import("@/lib/home/summary");
    const till = await buildHomeSummary({ dataId: org.dataId, can: (a) => a === "pos" });
    expect(till.kpis!.map((k) => k.key)).toEqual(expect.arrayContaining(["revenue", "takings"]));
    const none = await buildHomeSummary({ dataId: org.dataId, can: (a) => a === "tasks" });
    expect(none.kpis!.map((k) => k.key)).toEqual(["tasks"]);
  });

  it("Home: Needs you lists new enquiries, low stock, bills due, today's bookings and unpaid shop orders", async () => {
    await sql(`INSERT INTO site_leads (id, site_id, user_id, data, status, created_at) VALUES ($1, $5, $2, $3, 'new', $4)`, [randomUUID(), org.dataId, JSON.stringify({ name: "Ana Diaz", message: "Quote please" }), hoursAgo(2), randomUUID()]);
    await sql(`INSERT INTO products (id, user_id, name, kind, track_stock, stock_on_hand, reorder_point, active) VALUES ($1, $2, 'Oat milk', 'product', TRUE, 1, 5, TRUE)`, [randomUUID(), org.dataId]);
    await sql(`INSERT INTO supplier_bills (id, user_id, supplier_id, number, status, total_minor, paid_minor, currency, due_at) VALUES ($1, $2, 'sup-1', 'BILL-000001', 'open', 12000, 0, 'USD', $3)`, [randomUUID(), org.dataId, daysFromNow(2)]);
    await sql(`INSERT INTO orders (id, user_id, number, status, customer_name, customer_email, total_minor, currency, created_at) VALUES ($1, $2, 'ORD-000001', 'pending_payment', 'Ben', 'ben@example.test', 3000, 'USD', $3)`, [randomUUID(), org.dataId, hoursAgo(30)]);

    const { buildHomeSummary } = await import("@/lib/home/summary");
    const summary = await buildHomeSummary({ dataId: org.dataId, userId: org.userId, can: () => true });
    const kinds = new Set(summary.needsYou!.map((n) => n.kind));
    for (const k of ["lead", "low_stock", "bill", "shop_order"] as const) expect(kinds, k).toContain(k);
    expect(summary.needsYou!.find((n) => n.kind === "lead")!.href).toMatch(/^\/leads\?lead=/);

    // Each item needs the right area: a role that cannot open Leads or Billing does not see them.
    const limited = await buildHomeSummary({ dataId: org.dataId, userId: org.userId, can: (a) => a === "crm" });
    expect(limited.needsYou!.map((n) => n.kind)).not.toEqual(expect.arrayContaining(["lead"]));
    expect(limited.needsYou!.some((n) => ["lead", "low_stock", "bill", "shop_order"].includes(n.kind))).toBe(false);
  });

  it("Import: a product file with quantities tracks stock, writes opening stock and maps cost and price apart", async () => {
    const { runImport } = await import("@/lib/import/run");
    const { IMPORT_TARGETS } = await import("@/lib/import/targets");
    const res = await runImport(
      org.dataId,
      IMPORT_TARGETS.products,
      ["Item", "SKU", "Selling Price", "Unit Cost", "Qty"],
      [["Mug", "MUG-1", "9.50", "3.20", "12"], ["Poster", "POS-1", "4.00", "", ""]],
      { name: "Item", sku: "SKU", unit_price_minor: "Selling Price", cost_minor: "Unit Cost", stock_on_hand: "Qty" },
      { recordJob: false }
    );
    expect(res.inserted).toBe(2);
    const mug = await sqlOne<{ id: string; unit_price_minor: string; cost_minor: string; track_stock: boolean; stock_on_hand: number }>(`SELECT id, unit_price_minor, cost_minor, track_stock, stock_on_hand FROM products WHERE user_id = $1 AND sku = 'MUG-1'`, [org.dataId]);
    expect(mug).toMatchObject({ track_stock: true, stock_on_hand: 12 });
    expect(Number(mug!.unit_price_minor)).toBe(950);
    expect(Number(mug!.cost_minor)).toBe(320);
    const move = await sqlOne<{ kind: string; qty: number; note: string }>(`SELECT kind, qty, note FROM stock_movements WHERE user_id = $1 AND product_id = $2`, [org.dataId, mug!.id]);
    expect(move).toEqual({ kind: "receive", qty: 12, note: "Opening stock" });
    const poster = await sqlOne<{ id: string; track_stock: boolean }>(`SELECT id, track_stock FROM products WHERE user_id = $1 AND sku = 'POS-1'`, [org.dataId]);
    expect(poster!.track_stock).toBe(false);
    expect(await sqlOne(`SELECT 1 FROM stock_movements WHERE user_id = $1 AND product_id = $2`, [org.dataId, poster!.id])).toBeNull();
  });

  it("Import: a customer list keeps surnames and notes and files people as customers, not stalled leads", async () => {
    const { runImport } = await import("@/lib/import/run");
    const { IMPORT_TARGETS } = await import("@/lib/import/targets");
    const res = await runImport(
      org.dataId,
      IMPORT_TARGETS.crm_contacts,
      ["First Name", "Last Name", "Email Address", "Memo"],
      [["Ada", "Lovelace", "ada@example.test", "Prefers mornings"]],
      { first_name: "First Name", last_name: "Last Name", email: "Email Address", notes: "Memo" },
      { recordJob: false, defaults: { lifecycle: "customer" } }
    );
    expect(res.inserted).toBe(1);
    const c = await sqlOne<{ full_name: string; lifecycle: string; notes: string }>(`SELECT full_name, lifecycle, notes FROM crm_contacts WHERE user_id = $1 AND email = 'ada@example.test'`, [org.dataId]);
    expect(c).toEqual({ full_name: "Ada Lovelace", lifecycle: "customer", notes: "Prefers mornings" });
  });

  it("Import: the same file a second time adds nothing, with or without an email or SKU", async () => {
    const { runImport } = await import("@/lib/import/run");
    const { IMPORT_TARGETS } = await import("@/lib/import/targets");
    const people = () => runImport(org.dataId, IMPORT_TARGETS.crm_contacts, ["Name", "Phone"], [["Dee Fox", "'+44 7700 900777"]], { full_name: "Name", phone: "Phone" }, { recordJob: false });
    const goods = () => runImport(org.dataId, IMPORT_TARGETS.products, ["Item", "Price", "Qty"], [["Teapot", "12.00", "4"]], { name: "Item", unit_price_minor: "Price", stock_on_hand: "Qty" }, { recordJob: false });
    expect((await people()).inserted).toBe(1);
    expect((await people()).inserted).toBe(0);
    expect((await goods()).inserted).toBe(1);
    expect((await goods()).inserted).toBe(0);
    expect((await sqlOne<{ phone: string }>(`SELECT phone FROM crm_contacts WHERE user_id = $1 AND full_name = 'Dee Fox'`, [org.dataId]))!.phone).toBe("+44 7700 900777");
  });

  it("Home: spending a gift card is not counted as money coming in a second time", async () => {
    const { loadIncome } = await import("@/lib/home/income");
    const now = new Date();
    const window = { thisStart: new Date(now.getTime() - 3_600_000), lastStart: new Date(now.getTime() - 7_200_000), nextStart: new Date(now.getTime() + 3_600_000), dayStart: new Date(now.getTime() - 3_600_000), dayEnd: new Date(now.getTime() + 3_600_000) };
    const total = async () => (await loadIncome(org.dataId, window, ["pos", "invoices"])).reduce((sum, r) => sum + r.thisMonth, 0);
    const before = await total();

    const saleId = randomUUID();
    await sql(`INSERT INTO pos_sales (id, user_id, register_id, client_uuid, status, total_minor, currency, completed_at) VALUES ($1, $2, 'reg-1', $3, 'completed', 1000, 'USD', NOW())`, [saleId, org.dataId, randomUUID()]);
    for (const [method, amount] of [["cash", 400], ["gift_card", 600]] as const) {
      await sql(`INSERT INTO pos_payments (id, user_id, sale_id, method, amount_minor) VALUES ($1, $2, $3, $4, $5)`, [randomUUID(), org.dataId, saleId, method, amount]);
    }
    expect((await total()) - before).toBe(400);

    const invoiceId = randomUUID();
    await sql(`INSERT INTO invoices (id, user_id, number, status, total_minor, currency) VALUES ($1, $2, 'INV-900001', 'paid', 2500, 'USD')`, [invoiceId, org.dataId]);
    await sql(`INSERT INTO invoice_payments (id, invoice_id, provider, amount_minor, currency) VALUES ($1, $2, 'gift_card', 1500, 'USD')`, [randomUUID(), invoiceId]);
    await sql(`INSERT INTO invoice_payments (id, invoice_id, provider, amount_minor, currency) VALUES ($1, $2, 'cash', 1000, 'USD')`, [randomUUID(), invoiceId]);
    expect((await total()) - before).toBe(1400);
  });

  it("Leads: an enquiry whose customer was deleted gets one new record, not one per click", async () => {
    const leadId = randomUUID();
    await sql(`INSERT INTO site_leads (id, site_id, user_id, data, status, contact_id, created_at) VALUES ($1, $2, $3, $4, 'converted', 'deleted-contact', NOW())`, [leadId, randomUUID(), org.dataId, JSON.stringify({ name: "Eli Ray", phone: "+44 7700 900888" })]);
    const convert = await import("@/app/api/leads/convert/route");
    await api(convert.POST, "/api/leads/convert", { method: "POST", json: { leadId, to: "customer" }, expect: 201 });
    await api(convert.POST, "/api/leads/convert", { method: "POST", json: { leadId, to: "customer" }, expect: 200 });
    const n = await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM crm_contacts WHERE user_id = $1 AND full_name = 'Eli Ray'`, [org.dataId]);
    expect(Number(n!.n)).toBe(1);
  });

  it("Books: staff cannot read the ledger, profit reports or bank lines; managers still can", async () => {
    const pnl = await import("@/app/api/ledger/reports/pnl/route");
    const bank = await import("@/app/api/ledger/bank/lines/route");
    const accounts = await import("@/app/api/ledger/accounts/route");
    for (const role of ["member", "viewer"] as const) {
      setScope(org, { role });
      await api(pnl.GET, "/api/ledger/reports/pnl", { expect: 403 });
      await api(bank.GET, "/api/ledger/bank/lines", { expect: 403 });
      await api(accounts.GET, "/api/ledger/accounts", { expect: 403 });
    }
    setScope(org, { role: "manager" });
    const ok = await api(accounts.GET, "/api/ledger/accounts", {});
    expect(ok.status).not.toBe(403);
    setScope(org);
  });

  it("Team: the owner grants and takes back a role's access, and each change is audited; others cannot change it", async () => {
    const route = await import("@/app/api/team/roles/route");
    setScope(org, { role: "admin" });
    await api(route.PUT, "/api/team/roles", { method: "PUT", json: { role: "member", area: "books", level: "view" }, expect: 403 });

    setScope(org);
    const granted = await api<{ effective: Record<string, Record<string, { view: boolean; edit: boolean }>> }>(route.PUT, "/api/team/roles", { method: "PUT", json: { role: "member", area: "books", level: "view" }, expect: 200 });
    expect(granted.body.effective.member.books).toEqual({ view: true, edit: false });
    const row = await sqlOne<{ can_view: boolean; can_edit: boolean }>(`SELECT can_view, can_edit FROM role_area_overrides WHERE org_id = $1 AND role = 'member' AND area = 'books'`, [org.orgId]);
    expect(row).toEqual({ can_view: true, can_edit: false });

    await api(route.PUT, "/api/team/roles", { method: "PUT", json: { role: "viewer", area: "books", level: "edit" }, expect: 400 });
    await api(route.PUT, "/api/team/roles", { method: "PUT", json: { role: "admin", area: "books", level: "none" }, expect: 403 });

    await api(route.PUT, "/api/team/roles", { method: "PUT", json: { role: "member", area: "books", level: "none" }, expect: 200 });
    expect(await sqlOne(`SELECT 1 FROM role_area_overrides WHERE org_id = $1 AND role = 'member' AND area = 'books'`, [org.orgId])).toBeNull();

    const audits = await sql<{ entity_id: string; diff: string | null }>(`SELECT entity_id, diff FROM audit_log WHERE user_id = $1 AND entity = 'member_role' AND entity_id = 'member:books' ORDER BY created_at ASC`, [org.dataId]);
    expect(audits).toHaveLength(2);
    expect(audits[0].diff).toContain("view");
  });

  it("Leads: one click makes one customer (never two), then a draft quote and a booking", async () => {
    const leadId = randomUUID();
    await sql(`INSERT INTO site_leads (id, site_id, user_id, data, status, created_at) VALUES ($1, $4, $2, $3, 'new', NOW())`, [leadId, org.dataId, JSON.stringify({ name: "Cleo Park", email: "cleo@example.test", phone: "+44 7700 900555", message: "Need a quote for shelving" }), randomUUID()]);
    const convert = await import("@/app/api/leads/convert/route");

    const first = await api<{ created: boolean; contact: { id: string; lifecycle: string } }>(convert.POST, "/api/leads/convert", { method: "POST", json: { leadId, to: "customer" }, expect: 201 });
    expect(first.body.created).toBe(true);
    expect(first.body.contact.lifecycle).toBe("customer");
    const again = await api<{ created: boolean; contact: { id: string } }>(convert.POST, "/api/leads/convert", { method: "POST", json: { leadId, to: "customer" }, expect: 200 });
    expect(again.body.created).toBe(false);
    expect(again.body.contact.id).toBe(first.body.contact.id);
    const count = await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM crm_contacts WHERE user_id = $1 AND email = 'cleo@example.test'`, [org.dataId]);
    expect(Number(count!.n)).toBe(1);
    const lead = await sqlOne<{ status: string; contact_id: string }>(`SELECT status, contact_id FROM site_leads WHERE id = $1`, [leadId]);
    expect(lead).toEqual({ status: "converted", contact_id: first.body.contact.id });

    const quote = await api<{ quote: { number: string } }>(convert.POST, "/api/leads/convert", { method: "POST", json: { leadId, to: "quote" }, expect: 200 });
    expect(quote.body.quote.number).toBeTruthy();
    const q = await sqlOne<{ contact_id: string }>(`SELECT contact_id FROM quotes WHERE user_id = $1 AND number = $2`, [org.dataId, quote.body.quote.number]);
    expect(q!.contact_id).toBe(first.body.contact.id);

    const start = new Date(Date.now() + 3 * 86_400_000);
    start.setUTCHours(10, 0, 0, 0);
    const booked = await api<{ booking: { id: string } }>(convert.POST, "/api/leads/convert", { method: "POST", json: { leadId, to: "booking", booking: { startsAt: start.toISOString() } }, expect: 200 });
    const b = await sqlOne<{ contact_id: string }>(`SELECT contact_id FROM bookings WHERE id = $1 AND user_id = $2`, [booked.body.booking.id, org.dataId]);
    expect(b!.contact_id).toBe(first.body.contact.id);

    // An id from another workspace is not found.
    await api(convert.POST, "/api/leads/convert", { method: "POST", json: { leadId: "not-mine", to: "customer" }, expect: 404 });

    // The customer record carries the history.
    const history = await import("@/app/api/crm/contacts/[id]/history/route");
    const h = await api<{ history: Array<{ kind: string }> }>(history.GET, `/api/crm/contacts/${first.body.contact.id}/history`, { params: { id: first.body.contact.id }, expect: 200 });
    expect(h.body.history.map((i) => i.kind)).toEqual(expect.arrayContaining(["enquiry", "quote", "booking"]));
  });

  it("Business type: saved once, read back, and the menu data follows the role", async () => {
    const bt = await import("@/app/api/business-type/route");
    await api(bt.PUT, "/api/business-type", { method: "PUT", json: { type: "retail" }, expect: 200 });
    const read = await api<{ current: string }>(bt.GET, "/api/business-type", { expect: 200 });
    expect(read.body.current).toBe("retail");
    await api(bt.PUT, "/api/business-type", { method: "PUT", json: { type: "spaceship" }, expect: 400 });
    setScope(org, { role: "member" });
    await api(bt.PUT, "/api/business-type", { method: "PUT", json: { type: "salon" }, expect: 403 });
    const menu = await import("@/app/api/nav/menu/route");
    const m = await api<{ can: Record<string, boolean>; businessType: string }>(menu.GET, "/api/nav/menu", { expect: 200 });
    expect(m.body.businessType).toBe("retail");
    expect(m.body.can.books).toBe(false);
    expect(m.body.can.pos).toBe(true);
    setScope(org);
  });
});
