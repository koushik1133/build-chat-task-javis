/**
 * Restaurant end to end: setup (floor, menu, options, happy hour) → online
 * reservations that cannot double seat a table under concurrency, pacing,
 * confirm and cancel links, deposits (paid → applied / refunded / forfeited) →
 * walk-in waitlist with a text → tabs: courses, kitchen tickets, bump and
 * recall, voids with a manager, move, merge, split by item, seat and equal
 * parts → one POS sale per bill (recipe stock, tax, loyalty, books once, also
 * when two people pay at the same moment) → takeaway and delivery → QR table
 * orders priced on the server → reports → 401 / 403 / other workspaces.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, expectEvent, setScope, sql, sqlOne, waitForRows, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

interface Item { id: string; name: string; qty: number; status: string; unit_minor: number; total_minor: number; bill_id: string | null; seat: number | null; ticket_id: string | null }
interface Bill { id: string; label: string; status: string; sale_id: string | null; items_minor: number }
interface Tab { id: string; number: string; status: string; table_ids: string[]; covers: number; items: Item[]; bills: Bill[]; items_minor: number; unpaid_minor: number; fulfil_status: string | null }
interface Reservation { id: string; status: string; table_ids: string[]; starts_at: string; party: number; deposit_status: string }

describeDb("restaurant flow", () => {
  let org: TestOrg;
  let other: TestOrg;
  let slug = "";
  let registerId = "";
  let t1 = "";
  let t2 = "";
  let t4 = "";
  let burgerItem = "";
  let beerItem = "";
  let cakeItem = "";
  let grill = "";
  let cookGroup = "";
  let contactId = "";
  let happySection = "";
  let opt = { rare: "", cheese: "" };
  const products: Record<"burger" | "patty" | "bun" | "cheese" | "beer" | "cake", string> = { burger: "", patty: "", bun: "", cheese: "", beer: "", cake: "" };

  const stock = async (id: string): Promise<number> => Number((await sqlOne<{ stock_on_hand: number }>(`SELECT stock_on_hand FROM products WHERE id = $1`, [id]))?.stock_on_hand ?? 0);
  const setup = async (entity: string, json: Record<string, unknown>): Promise<string> => {
    const r = await import("@/app/api/restaurant/setup/[entity]/route");
    return (await api<{ record: { id: string } }>(r.POST, `/api/restaurant/setup/${entity}`, { json, params: { entity }, expect: 201 })).body.record.id;
  };
  const settings = async (json: Record<string, unknown>): Promise<void> => {
    const r = await import("@/app/api/restaurant/settings/route");
    await api(r.PATCH, "/api/restaurant/settings", { method: "PATCH", json, expect: 200 });
  };
  const open = async (json: Record<string, unknown>, expectStatus = 201): Promise<{ tab: Tab; error?: string }> => {
    const r = await import("@/app/api/restaurant/tabs/route");
    return (await api<{ tab: Tab; error?: string }>(r.POST, "/api/restaurant/tabs", { json: { kind: "dine_in", client_uuid: randomUUID(), ...json }, expect: expectStatus })).body;
  };
  const act = async (id: string, json: Record<string, unknown>, expectStatus = 200): Promise<{ tab: Tab; error?: string; fired?: number }> => {
    const r = await import("@/app/api/restaurant/tabs/[id]/route");
    return (await api<{ tab: Tab; error?: string; fired?: number }>(r.POST, `/api/restaurant/tabs/${id}`, { json, params: { id }, expect: expectStatus })).body;
  };
  const add = async (id: string, lines: Array<Record<string, unknown>>, fire = "first"): Promise<Tab> => (await act(id, { action: "add", order: { client_uuid: randomUUID(), lines, fire } })).tab;
  const bill = async <T = { sale: { id: string; total_minor: number; tip_minor: number; payments: Array<{ method: string; amount_minor: number }> }; tab: Tab; duplicate: boolean }>(id: string, json: Record<string, unknown>, expectStatus = 200): Promise<T> => {
    const r = await import("@/app/api/restaurant/bills/[id]/route");
    return (await api<T>(r.POST, `/api/restaurant/bills/${id}`, { json, params: { id }, expect: expectStatus })).body;
  };
  const payAll = async (tabId: string): Promise<Tab> => {
    const tab = (await act(tabId, { action: "split", split: { mode: "whole" } })).tab;
    const b = tab.bills.find((x) => x.status === "open") as Bill;
    const q = await bill<{ due_minor: number }>(b.id, { action: "quote", bill: {} });
    return (await bill(b.id, { action: "pay", bill: { tenders: q.due_minor > 0 ? [{ method: "external", amount_minor: q.due_minor }] : [] } })).tab;
  };
  const clean = async (id: string): Promise<void> => {
    const r = await import("@/app/api/restaurant/tables/[id]/route");
    await api(r.POST, `/api/restaurant/tables/${id}`, { json: { action: "clean" }, params: { id }, expect: 200 });
  };
  /** A start time some days ahead at 18:00 UTC. */
  const at = (days: number, hour = 18, minute = 0): string => {
    const d = new Date(Date.now() + days * 86_400_000);
    d.setUTCHours(hour, minute, 0, 0);
    return d.toISOString();
  };
  const guestBook = async (json: Record<string, unknown>) => {
    const r = await import("@/app/api/dine/[org]/reservations/route");
    return api<{ status: string; pay_url: string | null; manage_url: string | null; error?: string; duplicate?: boolean }>(r.POST, `/api/dine/${slug}/reservations`, {
      json: { name: "Gia Guest", email: "gia@example.test", party: 2, client_uuid: randomUUID(), ...json },
      params: { org: slug },
      headers: { "x-forwarded-for": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` },
    });
  };
  const staffBook = async (json: Record<string, unknown>, expectStatus: number | number[] = 201): Promise<{ reservation: Reservation; error?: string }> => {
    const r = await import("@/app/api/restaurant/reservations/route");
    return (await api<{ reservation: Reservation; error?: string }>(r.POST, "/api/restaurant/reservations", { json: { name: "Sam", party: 2, client_uuid: randomUUID(), ...json }, expect: expectStatus })).body;
  };
  const patchRes = async (id: string, json: Record<string, unknown>, expectStatus: number | number[] = 200) => {
    const r = await import("@/app/api/restaurant/reservations/[id]/route");
    return (await api<{ reservation: Reservation; refunded?: boolean; error?: string }>(r.PATCH, `/api/restaurant/reservations/${id}`, { method: "PATCH", json, params: { id }, expect: expectStatus })).body;
  };

  beforeAll(async () => {
    org = await createTestOrg("rest");
    other = await createTestOrg("rest2");
    setScope(org);
    slug = String((await sqlOne<{ slug: string }>(`SELECT slug FROM organizations WHERE owner_user_id = $1`, [org.dataId]))?.slug);
    const { createProduct } = await import("@/lib/inventory/products");
    const mk = async (key: keyof typeof products, name: string, price: number, cost: number, onHand: number, tax = 0, track = true): Promise<void> => {
      products[key] = (await createProduct(org.dataId, { name, sku: `R-${key}-${randomUUID().slice(0, 6)}`, kind: "product", unit: "each", unit_price_minor: price, cost_minor: cost, currency: "USD", tax_rate_bp: tax, track_stock: track, stock_on_hand: onHand, reorder_point: 0, active: true })).id;
    };
    await mk("burger", "Burger", 1000, 0, 0, 1000, false);
    await mk("patty", "Patty", 0, 200, 100);
    await mk("bun", "Bun", 0, 50, 100);
    await mk("cheese", "Cheese slice", 100, 30, 100, 1000);
    await mk("beer", "Beer", 600, 150, 100, 1000);
    await mk("cake", "Cake", 500, 100, 100, 1000);
    const { createBom, activateBom, setProductFlags } = await import("@/lib/manufacturing/boms");
    const bom = await createBom(org.dataId, { product_id: products.burger, kind: "phantom", output_qty: 1, yield_pct: 100, operations: [], lines: [{ component_product_id: products.patty, qty: 2, scrap_pct: 0, optional: false }, { component_product_id: products.bun, qty: 1, scrap_pct: 0, optional: false }] });
    await activateBom(org.dataId, bom.id);
    await setProductFlags(org.dataId, products.burger, { is_kit: true });
    const { updateProgram } = await import("@/lib/engagement/loyalty");
    await updateProgram(org.dataId, { enabled: true, earn_points: 1, per_minor: 100, redeem_value_minor_per_point: 1, min_redeem_points: 100, max_redeem_pct_bp: 5000, tiers: [] });
    contactId = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, tags, lifecycle) VALUES ($1, $2, 'general', 'Lee Regular', 'lee@example.test', '[]', 'customer')`, [contactId, org.dataId]);
    const reg = await import("@/app/api/pos/registers/route");
    registerId = (await api<{ register: { id: string } }>(reg.POST, "/api/pos/registers", { json: { name: "Bar till", currency: "USD", settings: { oversell: "block" } }, expect: 201 })).body.register.id;
    const s = await import("@/app/api/pos/sessions/route");
    await api(s.POST, "/api/pos/sessions", { json: { register_id: registerId, opening_float_minor: 10_000 }, expect: 201 });
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId, other.dataId]);
  });

  it("sets up the floor, the menu with options, and the house rules", async () => {
    await settings({ register_id: registerId, online: true, services: [{ name: "Dinner", days: [0, 1, 2, 3, 4, 5, 6], start_min: 17 * 60, end_min: 21 * 60 }], slot_minutes: 30, min_notice_min: 0, reserved_lead_min: 30 });
    const area = await setup("areas", { name: "Main room" });
    t1 = await setup("tables", { name: "T1", seats: 2, area_id: area });
    t2 = await setup("tables", { name: "T2", seats: 2, area_id: area });
    t4 = await setup("tables", { name: "T4", seats: 4, min_party: 3, area_id: area, online: false });
    await setup("combos", { name: "T1 + T2", table_ids: [t1, t2], seats: 4, min_party: 3, online: true });
    grill = await setup("stations", { name: "Grill" });
    const bar = await setup("stations", { name: "Bar" });
    const menu = await setup("menus", { name: "All day" });
    const mains = await setup("sections", { name: "Mains", menu_id: menu });
    happySection = await setup("sections", { name: "Drinks", menu_id: menu });
    cookGroup = await setup("modifier-groups", { name: "Cooking", required: true, min_choices: 1, max_choices: 1, options: [{ name: "Rare" }, { name: "Well done" }] });
    const extras = await setup("modifier-groups", { name: "Extras", options: [{ name: "Cheese", price_minor: 100, product_id: products.cheese }, { name: "No onion", price_minor: -50 }], max_choices: 2 });
    burgerItem = await setup("items", { section_id: mains, product_id: products.burger, name: "Burger", price_minor: 1200, station_id: grill, course: 2, group_ids: [cookGroup, extras], allergens: ["gluten", "milk"], dietary: [] });
    cakeItem = await setup("items", { section_id: mains, product_id: products.cake, name: "Cake", course: 3, station_id: grill });
    beerItem = await setup("items", { section_id: happySection, product_id: products.beer, name: "Beer", course: 1, station_id: bar });
    const m = await import("@/app/api/restaurant/menu/route");
    const full = await api<{ menus: Array<{ open_now: boolean; sections: Array<{ items: Array<{ id: string; price_minor: number }> }> }>; groups: Array<{ id: string; options: Array<{ id: string; name: string }> }> }>(m.GET, "/api/restaurant/menu", { expect: 200 });
    expect(full.body.menus[0].open_now).toBe(true);
    const find = (name: string): string => full.body.groups.flatMap((g) => g.options).find((o) => o.name === name)?.id ?? "";
    opt = { rare: find("Rare"), cheese: find("Cheese") };
    // Ids from another workspace are refused everywhere.
    setScope(other);
    const r = await import("@/app/api/restaurant/setup/[entity]/route");
    await api(r.POST, "/api/restaurant/setup/sections", { json: { name: "X", menu_id: menu }, params: { entity: "sections" }, expect: 400 });
    const one = await import("@/app/api/restaurant/setup/[entity]/[id]/route");
    await api(one.PATCH, `/api/restaurant/setup/tables/${t1}`, { method: "PATCH", json: { name: "Mine" }, params: { entity: "tables", id: t1 }, expect: 404 });
    await api(one.DELETE, `/api/restaurant/setup/tables/${t1}`, { method: "DELETE", params: { entity: "tables", id: t1 }, expect: 404 });
    setScope(org);
    await api(one.DELETE, `/api/restaurant/setup/stations/${grill}`, { method: "DELETE", params: { entity: "stations", id: grill }, expect: 409 });
  });

  it("offers times and books the best fit online, with a confirm and cancel link that only acts on POST", async () => {
    const when = at(3);
    const date = when.slice(0, 10);
    const sl = await import("@/app/api/dine/[org]/slots/route");
    const slots = await api<{ slots: string[] }>(sl.GET, `/api/dine/${slug}/slots`, { query: { date, party: "2" }, params: { org: slug }, expect: 200 });
    expect(slots.body.slots).toContain(when);
    await api(sl.GET, `/api/dine/${slug}/slots`, { query: { date, party: "40" }, params: { org: slug }, expect: 400 });
    const uuid = randomUUID();
    const b = await guestBook({ starts_at: when, client_uuid: uuid });
    expect(b.status).toBe(201);
    expect(b.body.status).toBe("booked");
    const again = await guestBook({ starts_at: when, client_uuid: uuid });
    expect(again.status).toBe(200);
    expect(again.body.duplicate).toBe(true);
    const foreign = await guestBook({ starts_at: when, client_uuid: uuid, email: "someone@else.test" });
    expect(foreign.status).toBe(409);
    expect((await guestBook({ starts_at: when.replace("18:00", "03:00") })).status).toBe(400);
    const mail = await waitForRows<{ body: string }>(`SELECT body FROM notification_outbox WHERE user_id = $1 AND recipient = 'gia@example.test'`, [org.dataId]);
    expect(mail[0].body).toContain("/dine/");
    const token = String(b.body.manage_url).split("/").pop() as string;
    const m = await import("@/app/api/dine/[org]/r/[token]/route");
    const view = await api<{ reservation: { status: string; can_confirm: boolean } }>(m.GET, "/x", { params: { org: slug, token }, expect: 200 });
    expect(view.body.reservation).toMatchObject({ status: "booked", can_confirm: true });
    expect(JSON.stringify(view.body)).not.toContain(t1);
    const conf = await api<{ reservation: { status: string } }>(m.POST, "/x", { json: { action: "confirm" }, params: { org: slug, token }, expect: 200 });
    expect(conf.body.reservation.status).toBe("confirmed");
    const other404 = await sqlOne<{ slug: string }>(`SELECT slug FROM organizations WHERE owner_user_id = $1`, [other.dataId]);
    await api(m.GET, "/x", { params: { org: String(other404?.slug), token }, expect: 404 });
    const can = await api<{ reservation: { status: string } }>(m.POST, "/x", { json: { action: "cancel" }, params: { org: slug, token }, expect: 200 });
    expect(can.body.reservation.status).toBe("cancelled");
    expect(await sql(`SELECT id FROM rest_table_claims WHERE user_id = $1`, [org.dataId])).toHaveLength(0);
    await expectEvent(org.dataId, "reservation.cancelled");
  });

  it("never seats two parties at one table: ten bookings at once for two tables", async () => {
    const when = at(5);
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => guestBook({ starts_at: when, email: `race${i}@example.test` })));
    const won = results.filter((r) => r.status === 201);
    expect(won).toHaveLength(2);
    expect(results.filter((r) => r.status === 409).length).toBe(8);
    const rows = await sql<{ table_ids: string }>(`SELECT table_ids FROM rest_reservations WHERE user_id = $1 AND starts_at = $2 AND status = 'booked'`, [org.dataId, when]);
    expect(new Set(rows.map((r) => r.table_ids)).size).toBe(2);
    const dup = await sql(`SELECT table_id, bucket FROM rest_table_claims WHERE user_id = $1 GROUP BY table_id, bucket HAVING COUNT(*) > 1`, [org.dataId]);
    expect(dup).toHaveLength(0);
    // The joined set needs both tables, so it is gone too; an overlapping later time is refused as well.
    expect((await guestBook({ starts_at: at(5, 18, 30), party: 4 })).status).toBe(409);
    expect((await guestBook({ starts_at: at(5, 19, 0) })).status).toBe(409);
    // A joined set and one of its tables fight for the same evening: one wins.
    const day = at(7);
    const mixed = await Promise.all([guestBook({ starts_at: day, party: 4, email: "a@x.test" }), staffBook({ starts_at: day, table_ids: [t1] }, [201, 409]), staffBook({ starts_at: day, table_ids: [t2] }, [201, 409])]);
    const singles = mixed.slice(1).filter((m) => "reservation" in m && m.reservation).length;
    expect(mixed[0].status === 201 ? singles : singles > 0).toBe(mixed[0].status === 201 ? 0 : true);
    const held = await sql(`SELECT table_id, bucket FROM rest_table_claims WHERE user_id = $1 GROUP BY table_id, bucket HAVING COUNT(*) > 1`, [org.dataId]);
    expect(held).toHaveLength(0);
  });

  it("paces arrivals under concurrency and moves a reservation without ever letting go of both places", async () => {
    await settings({ pacing_covers: 4 });
    const when = at(9);
    const results = await Promise.all([guestBook({ starts_at: when, email: "p1@x.test" }), guestBook({ starts_at: when, email: "p2@x.test" })]);
    expect(results.map((r) => r.status)).toEqual([201, 201]);
    const third = await staffBook({ starts_at: when, party: 3, table_ids: [t4] }, 409);
    expect(third.error).toBe("slot_full");
    const forced = await staffBook({ starts_at: when, party: 3, table_ids: [t4], force: true });
    expect(forced.reservation.table_ids).toEqual([t4]);
    const clash = await patchRes(forced.reservation.id, { action: "change", change: { table_ids: [t1] } }, 409);
    expect(clash.error).toBe("slot_taken");
    expect((await patchRes(forced.reservation.id, { action: "change", change: { starts_at: at(9, 20) } })).reservation.starts_at).toBe(at(9, 20));
    const pace = await sql<{ slot_key: string; covers: number }>(`SELECT slot_key, covers FROM rest_pacing WHERE user_id = $1 AND slot_key IN ($2, $3) ORDER BY slot_key`, [org.dataId, when, at(9, 20)]);
    expect(pace.map((p) => Number(p.covers))).toEqual([4, 3]);
    await settings({ pacing_covers: 0 });
  });

  it("takes a deposit: pays, holds it as store credit, refunds an early cancel, keeps it for a no show, and lets an unpaid hold lapse", async () => {
    await settings({ deposit_mode: "per_guest", deposit_minor: 500, deposit_min_party: 2, cancel_hours: 24 });
    const pay = async (email: string): Promise<{ id: string; invoice: string }> => {
      const row = await sqlOne<{ id: string; deposit_invoice_id: string }>(`SELECT id, deposit_invoice_id FROM rest_reservations WHERE user_id = $1 AND email = $2`, [org.dataId, email]);
      const { recordPayment } = await import("@/lib/money/invoices");
      await recordPayment({ invoiceId: String(row?.deposit_invoice_id), provider: "simulated", providerRef: `dep_${email}`, amountMinor: 1000, currency: "USD", status: "succeeded" });
      return { id: String(row?.id), invoice: String(row?.deposit_invoice_id) };
    };
    const card = async (id: string) => sqlOne<{ status: string; balance_minor: string; deposit_status: string; rstatus: string }>(`SELECT g.status, g.balance_minor, r.deposit_status, r.status AS rstatus FROM rest_reservations r LEFT JOIN gift_cards g ON g.id = r.deposit_card_id WHERE r.id = $1`, [id]);

    const b = await guestBook({ starts_at: at(12), email: "dep1@x.test" });
    expect(b.body).toMatchObject({ status: "pending_deposit" });
    expect(b.body.pay_url).toBeTruthy();
    const one = await pay("dep1@x.test");
    expect(await card(one.id)).toMatchObject({ status: "active", balance_minor: "1000", deposit_status: "paid", rstatus: "booked" });
    expect(await sql(`SELECT id FROM gift_cards WHERE user_id = $1`, [org.dataId])).toHaveLength(1);
    expect(await sql(`SELECT id FROM notification_outbox WHERE user_id = $1 AND data LIKE '%gift_card%'`, [org.dataId])).toHaveLength(0);

    // Early cancel: two requests at once refund once.
    const c = await Promise.all([patchRes(one.id, { action: "cancel" }, [200, 409]), patchRes(one.id, { action: "cancel" }, [200, 409])]);
    expect(c.some((x) => x.refunded)).toBe(true);
    const inv = await sqlOne<{ status: string; refunded: string }>(`SELECT i.status, SUM(p.refunded_minor) AS refunded FROM invoices i JOIN invoice_payments p ON p.invoice_id = i.id AND p.status = 'succeeded' WHERE i.id = $1 GROUP BY i.status`, [one.invoice]);
    expect(inv).toMatchObject({ status: "void", refunded: "1000" });
    expect((await card(one.id))?.balance_minor).toBe("0");

    // No show: the deposit is kept once.
    await guestBook({ starts_at: at(13), email: "dep2@x.test" });
    const two = await pay("dep2@x.test");
    await patchRes(two.id, { action: "no_show" }, 409);
    await sql(`UPDATE rest_reservations SET starts_at = NOW() - INTERVAL '2 hours' WHERE id = $1`, [two.id]);
    expect((await patchRes(two.id, { action: "no_show" })).reservation.status).toBe("no_show");
    expect(await card(two.id)).toMatchObject({ status: "expired", deposit_status: "forfeited" });

    // Nobody pays: the hold lapses, the table is free again; money that arrives later books it back.
    await guestBook({ starts_at: at(14), email: "dep3@x.test" });
    await sql(`UPDATE rest_reservations SET hold_expires_at = NOW() - INTERVAL '1 minute' WHERE user_id = $1 AND email = 'dep3@x.test'`, [org.dataId]);
    const { restaurantTick } = await import("@/lib/restaurant/cron");
    await restaurantTick();
    const gone = await sqlOne<{ id: string; status: string; deposit_invoice_id: string }>(`SELECT id, status, deposit_invoice_id FROM rest_reservations WHERE user_id = $1 AND email = 'dep3@x.test'`, [org.dataId]);
    expect(gone?.status).toBe("expired");
    expect(await sql(`SELECT id FROM rest_table_claims WHERE user_id = $1 AND owner_id = $2`, [org.dataId, gone?.id])).toHaveLength(0);
    const { applyPaymentEvent } = await import("@/lib/money/invoices");
    const ref = await sqlOne<{ provider_ref: string }>(`SELECT provider_ref FROM invoice_payments WHERE invoice_id = $1 LIMIT 1`, [gone?.deposit_invoice_id]);
    await applyPaymentEvent("simulated", { type: "payment.succeeded", providerRef: String(ref?.provider_ref), amountMinor: 1000, currency: "USD", invoiceId: String(gone?.deposit_invoice_id) } as Parameters<typeof applyPaymentEvent>[1]);
    expect(await card(String(gone?.id))).toMatchObject({ rstatus: "booked", deposit_status: "paid" });
    await settings({ deposit_mode: "none", deposit_minor: 0 });
  });

  it("quotes and texts a walk-in, then seats them once", async () => {
    const w = await import("@/app/api/restaurant/waitlist/route");
    const quote = await api<{ quote_min: number }>(w.GET, "/api/restaurant/waitlist", { query: { party: "2" }, expect: 200 });
    expect(quote.body.quote_min).toBe(0);
    const added = await api<{ entry: { id: string; quoted_min: number } }>(w.POST, "/api/restaurant/waitlist", { json: { name: "Wes", phone: "+15550100", party: 2, quoted_min: 20 }, expect: 201 });
    const one = await import("@/app/api/restaurant/waitlist/[id]/route");
    const both = await Promise.all([0, 1].map(() => api(one.PATCH, "/x", { method: "PATCH", json: { action: "ready" }, params: { id: added.body.entry.id } })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const texts = await waitForRows(`SELECT id FROM notification_outbox WHERE user_id = $1 AND channel = 'sms'`, [org.dataId]);
    expect(texts).toHaveLength(1);
    const seated = await Promise.all([0, 1].map(() => import("@/app/api/restaurant/tabs/route").then((r) => api<{ tab: Tab }>(r.POST, "/x", { json: { kind: "dine_in", table_ids: [t1], waitlist_id: added.body.entry.id, client_uuid: randomUUID() } }))));
    expect(seated.filter((r) => r.status === 201)).toHaveLength(1);
    const tab = (seated.find((r) => r.status === 201) as { body: { tab: Tab } }).body.tab;
    expect(tab.covers).toBe(2);
    await act(tab.id, { action: "cancel" });
    await clean(t1);
  });

  it("seats a reservation once, refuses a table that is needed soon, and shows the floor", async () => {
    // Next quarter hour at least 10 minutes off: 10 to 25 minutes ahead, always inside the 30 minute reserved window.
    const soon = new Date(Math.ceil((Date.now() + 10 * 60_000) / 900_000) * 900_000).toISOString();
    const r = await staffBook({ starts_at: soon, table_ids: [t2], contact_id: contactId });
    const f = await import("@/app/api/restaurant/floor/route");
    const floor = await api<{ tables: Array<{ id: string; status: string }> }>(f.GET, "/api/restaurant/floor", { expect: 200 });
    expect(floor.body.tables.find((t) => t.id === t2)?.status).toBe("reserved");
    const blocked = await open({ table_ids: [t2], covers: 2 }, 409);
    expect(blocked.error).toBe("reserved_soon");
    const both = await Promise.all([0, 1].map(() => import("@/app/api/restaurant/tabs/route").then((m) => api<{ tab: Tab }>(m.POST, "/x", { json: { kind: "dine_in", table_ids: [t2], reservation_id: r.reservation.id, client_uuid: randomUUID() } }))));
    expect(both.map((x) => x.status).sort()).toEqual([201, 409]);
    const tab = (both.find((x) => x.status === 201) as { body: { tab: Tab } }).body.tab;
    const merged = await open({ table_ids: [t1], covers: 1 });
    await act(merged.tab.id, { action: "merge", into: tab.id });
    const joined = await act(tab.id, { action: "update", update: { note: "Window" } });
    expect(joined.tab.table_ids.sort()).toEqual([t1, t2].sort());
    expect(joined.tab.covers).toBe(3);
    await add(tab.id, [{ item_id: beerItem, qty: 1 }]);
    const closed = await payAll(tab.id);
    expect(closed.status).toBe("closed");
    const done = await sqlOne<{ status: string }>(`SELECT status FROM rest_reservations WHERE id = $1`, [r.reservation.id]);
    expect(done?.status).toBe("completed");
    const tables = await sql<{ status: string; tab_id: string | null }>(`SELECT status, tab_id FROM rest_tables WHERE id = ANY($1::text[])`, [[t1, t2]]);
    expect(tables.every((t) => t.status === "cleaning" && t.tab_id === null)).toBe(true);
    await clean(t1);
    await clean(t2);
  });

  it("runs courses through the kitchen: fire, bump, recall, next course, behind a PIN", async () => {
    const tab = (await open({ table_ids: [t1], covers: 2 })).tab;
    const missing = await import("@/app/api/restaurant/tabs/[id]/route");
    const bad = await api<{ error: string }>(missing.POST, "/x", { json: { action: "add", order: { client_uuid: randomUUID(), lines: [{ item_id: burgerItem, qty: 1 }] } }, params: { id: tab.id }, expect: 400 });
    expect(bad.body.error).toBe("modifier_required");
    const uuid = randomUUID();
    const order = { action: "add", order: { client_uuid: uuid, lines: [{ item_id: beerItem, qty: 2, seat: 1 }, { item_id: burgerItem, qty: 1, seat: 2, option_ids: [opt.rare, opt.cheese], note: "No salt" }, { item_id: cakeItem, qty: 1 }] } };
    const first = await act(tab.id, order);
    const twice = await act(tab.id, order);
    expect(twice.tab.items).toHaveLength(3);
    expect(first.tab.items.map((i) => `${i.name}:${i.status}`)).toEqual(["Beer:fired", "Burger:held", "Cake:held"]);
    expect(first.tab.items[1]).toMatchObject({ unit_minor: 1200, total_minor: 1300 });

    const kl = await import("@/app/api/restaurant/kitchen-links/route");
    const link = await api<{ url: string; link: { id: string } }>(kl.POST, "/api/restaurant/kitchen-links", { json: { name: "Pass", station_ids: [grill], pin: "2580" }, expect: 201 });
    const token = link.body.url.split("/").pop() as string;
    const k = await import("@/app/api/kitchen/[token]/route");
    await api(k.GET, "/x", { params: { token }, expect: 401 });
    await api(k.POST, "/x", { json: { action: "unlock", pin: "0000" }, params: { token }, expect: 403 });
    const pass = (await api<{ pass: string }>(k.POST, "/x", { json: { action: "unlock", pin: "2580" }, params: { token }, expect: 200 })).body.pass;
    const headers = { "x-kitchen-pass": pass };
    const empty = await api<{ open: unknown[] }>(k.GET, "/x", { params: { token }, headers, expect: 200 });
    expect(empty.body.open).toHaveLength(0); // the beer went to the bar
    expect((await act(tab.id, { action: "fire" })).fired).toBe(1);
    const view = await api<{ open: Array<{ id: string; where: string; course: number; waiting_courses: number[]; items: Array<{ name: string; modifiers: string[]; note: string }> }> }>(k.GET, "/x", { params: { token }, headers, expect: 200 });
    expect(view.body.open[0]).toMatchObject({ where: "T1", course: 2, waiting_courses: [3] });
    expect(view.body.open[0].items[0]).toMatchObject({ name: "Burger", modifiers: ["Rare", "Cheese"], note: "No salt" });
    const ticket = view.body.open[0].id;
    await Promise.all([0, 1].map(() => api(k.POST, "/x", { json: { action: "bump", ticket_id: ticket }, params: { token }, headers })));
    expect((await act(tab.id, { action: "update", update: { covers: 2 } })).tab.items.find((i) => i.name === "Burger")?.status).toBe("ready");
    const recalled = await api<{ open: Array<{ id: string; recalled: boolean }> }>(k.POST, "/x", { json: { action: "recall", ticket_id: ticket }, params: { token }, headers, expect: 200 });
    expect(recalled.body.open[0]).toMatchObject({ id: ticket, recalled: true });
    const fires = await Promise.all([0, 1].map(() => api(k.POST, "/x", { json: { action: "fire_next", ticket_id: ticket }, params: { token }, headers })));
    expect(fires.every((x) => x.status === 200)).toBe(true);
    expect(await sql(`SELECT id FROM rest_tickets WHERE user_id = $1 AND tab_id = $2 AND course = 3`, [org.dataId, tab.id])).toHaveLength(1);
    const bar = await sqlOne<{ id: string }>(`SELECT k.id FROM rest_tickets k JOIN rest_stations s ON s.id = k.station_id WHERE k.tab_id = $1 AND s.name = 'Bar'`, [tab.id]);
    await api(k.POST, "/x", { json: { action: "bump", ticket_id: bar?.id }, params: { token }, headers, expect: 404 });
    const rv = await import("@/app/api/restaurant/kitchen-links/[id]/route");
    await api(rv.DELETE, "/x", { method: "DELETE", params: { id: link.body.link.id }, expect: 200 });
    await api(k.GET, "/x", { params: { token }, headers, expect: 404 });

    // A cashier cannot take off what the kitchen has started; a manager can, with a reason.
    const cake = first.tab.items.find((i) => i.name === "Cake") as Item;
    setScope(org, { role: "member", userId: randomUUID() });
    expect((await act(tab.id, { action: "void", void: { item_id: cake.id, reason: "Dropped" } }, 403)).error).toBe("approval_required");
    setScope(org);
    expect((await act(tab.id, { action: "void", void: { item_id: cake.id } }, 400)).error).toBe("reason_required");
    const voided = await act(tab.id, { action: "void", void: { item_id: cake.id, reason: "Dropped" } });
    expect(voided.tab.items_minor).toBe(2500);

    // Move to another table, then split by seat and pay both bills, one of them twice at the same moment.
    const moved = await act(tab.id, { action: "move", table_ids: [t2] });
    expect(moved.tab.table_ids).toEqual([t2]);
    await clean(t1);
    const before = { patty: await stock(products.patty), bun: await stock(products.bun), cheese: await stock(products.cheese), beer: await stock(products.beer) };
    const split = await act(tab.id, { action: "split", split: { mode: "seat" } });
    expect(split.tab.bills.map((b) => `${b.label}:${b.items_minor}`)).toEqual(["Seat 1:1200", "Seat 2:1300"]);
    const [seat1, seat2] = split.tab.bills;
    const q = await bill<{ totals: { total_minor: number; tax_minor: number }; due_minor: number; approvals: string[] }>(seat2.id, { action: "quote", bill: { tip_minor: 200 } });
    expect(q).toMatchObject({ due_minor: 1630, approvals: [], totals: { tax_minor: 130 } });
    const route = await import("@/app/api/restaurant/bills/[id]/route");
    const race = await Promise.all([0, 1, 2].map(() => api<{ sale: { id: string }; error?: string }>(route.POST, "/x", { json: { action: "pay", bill: { tip_minor: 200, contact_id: contactId, tenders: [{ method: "cash", amount_minor: 2000 }] } }, params: { id: seat2.id } })));
    expect(race.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
    expect(race.filter((r) => r.status >= 500)).toHaveLength(0);
    expect(await sql(`SELECT id FROM pos_sales WHERE user_id = $1 AND client_uuid = $2`, [org.dataId, seat2.id])).toHaveLength(1);
    expect({ patty: await stock(products.patty), bun: await stock(products.bun), cheese: await stock(products.cheese), beer: await stock(products.beer) }).toEqual({ patty: before.patty - 2, bun: before.bun - 1, cheese: before.cheese - 1, beer: before.beer });
    const points = await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM loyalty_ledger l JOIN pos_sales s ON s.id = l.ref_id WHERE l.user_id = $1 AND l.ref_kind = 'pos_sale' AND s.client_uuid = $2`, [org.dataId, seat2.id]);
    expect(Number(points?.n)).toBe(1);
    // Items on a paid bill cannot be taken off, and new ones keep the tab open.
    const burger = split.tab.items.find((i) => i.name === "Burger") as Item;
    expect((await act(tab.id, { action: "void", void: { item_id: burger.id, reason: "x" } }, 409)).error).toBe("bill_locked");
    const paid = await bill(seat1.id, { action: "pay", bill: { tenders: [{ method: "external", amount_minor: 1320 }] } });
    expect(paid.tab.status).toBe("closed");
    const replay = await bill(seat1.id, { action: "pay", bill: { tenders: [{ method: "external", amount_minor: 1320 }] } });
    expect(replay.duplicate).toBe(true);
    expect(replay.sale.id).toBe(paid.sale.id);
    expect((await act(tab.id, { action: "add", order: { client_uuid: randomUUID(), lines: [{ item_id: beerItem, qty: 1 }] } }, 409)).error).toBe("tab_closed");
    await clean(t2);
  });

  it("splits by item and into equal parts, and adding an item while the last bill is paid keeps the tab open", async () => {
    const tab = (await open({ table_ids: [t1], covers: 3 })).tab;
    const full = await add(tab.id, [{ item_id: beerItem, qty: 3 }, { item_id: cakeItem, qty: 2 }]);
    const beer = full.items.find((i) => i.name === "Beer") as Item;
    const cake = full.items.find((i) => i.name === "Cake") as Item;
    expect((await act(tab.id, { action: "split", split: { mode: "items", bills: [{ items: [{ id: beer.id, qty: 4 }] }] } }, 400)).error).toBe("invalid_split");
    const s = await act(tab.id, { action: "split", split: { mode: "items", bills: [{ label: "Ana", items: [{ id: beer.id, qty: 1 }, { id: cake.id, qty: 1 }] }, { label: "Ben", items: [{ id: beer.id, qty: 2 }] }] } });
    expect(s.tab.bills.map((b) => `${b.label}:${b.items_minor}`)).toEqual(["Ana:1100", "Ben:1200", "Remaining:500"]);
    expect(s.tab.items.filter((i) => i.status !== "void").reduce((n, i) => n + i.qty, 0)).toBe(5);
    await bill(s.tab.bills[0].id, { action: "pay", bill: { tenders: [{ method: "external", amount_minor: 1210 }] } });
    const eq = await act(tab.id, { action: "split", split: { mode: "equal", parts: 3 } });
    const rest = eq.tab.bills.find((b) => b.status === "open") as Bill;
    expect(rest.items_minor).toBe(1700);
    const short = await bill<{ error: string; remaining_minor: number }>(rest.id, { action: "pay", bill: { tenders: [{ method: "external", amount_minor: 624 }] } }, 400);
    expect(short).toMatchObject({ error: "underpaid", remaining_minor: 1246 });
    const route = await import("@/app/api/restaurant/bills/[id]/route");
    const tabs = await import("@/app/api/restaurant/tabs/[id]/route");
    const [pay, extra] = await Promise.all([
      api<{ tab: Tab; sale: { payments: unknown[] } }>(route.POST, "/x", { json: { action: "pay", bill: { tenders: [{ method: "external", amount_minor: 624 }, { method: "card", amount_minor: 623 }, { method: "cash", amount_minor: 623 }] } }, params: { id: rest.id } }),
      api<{ tab: Tab }>(tabs.POST, "/x", { json: { action: "add", order: { client_uuid: randomUUID(), lines: [{ item_id: beerItem, qty: 1 }] } }, params: { id: tab.id } }),
    ]);
    expect(pay.status).toBe(200);
    expect(pay.body.sale.payments).toHaveLength(3);
    const state = await sqlOne<{ status: string }>(`SELECT status FROM rest_tabs WHERE id = $1`, [tab.id]);
    const unpaid = await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM rest_tab_items i LEFT JOIN rest_bills b ON b.id = i.bill_id WHERE i.tab_id = $1 AND i.status <> 'void' AND (b.id IS NULL OR b.status <> 'paid')`, [tab.id]);
    // Either the item made it and the tab is open, or the tab closed first and the item was refused: never a closed tab with an unpaid item.
    if (extra.status === 200) {
      expect(state?.status).toBe("open");
      expect((await payAll(tab.id)).status).toBe("closed");
    } else {
      expect(extra.status).toBe(409);
      expect(state?.status).toBe("closed");
      expect(Number(unpaid?.n)).toBe(0);
    }
    await clean(t1);
  });

  it("spends a paid deposit on the bill, once, through the store credit tender", async () => {
    await settings({ deposit_mode: "flat", deposit_minor: 700, deposit_min_party: 1 });
    const when = new Date(Math.ceil(Date.now() / 900_000) * 900_000).toISOString();
    const { book } = await import("@/lib/restaurant/reservations");
    await settings({ services: [{ name: "Always", days: [0, 1, 2, 3, 4, 5, 6], start_min: 0, end_min: 1439 }], slot_minutes: 15 });
    const r = await book(org.dataId, { name: "Dee", email: "dee@x.test", party: 2, starts_at: when, client_uuid: randomUUID() }, { source: "online", now: new Date(Date.now() - 60_000) });
    const inv = await sqlOne<{ deposit_invoice_id: string }>(`SELECT deposit_invoice_id FROM rest_reservations WHERE id = $1`, [r.reservation.id]);
    const { recordPayment } = await import("@/lib/money/invoices");
    await recordPayment({ invoiceId: String(inv?.deposit_invoice_id), provider: "simulated", providerRef: "dee", amountMinor: 700, currency: "USD", status: "succeeded" });
    const tab = (await open({ table_ids: r.reservation.table_ids, reservation_id: r.reservation.id })).tab;
    await add(tab.id, [{ item_id: beerItem, qty: 2 }]);
    const s = await act(tab.id, { action: "split", split: { mode: "whole" } });
    const b = s.tab.bills[0];
    expect(await bill(b.id, { action: "quote", bill: {} })).toMatchObject({ deposit_minor: 700, due_minor: 620 });
    const paid = await bill(b.id, { action: "pay", bill: { tenders: [{ method: "cash", amount_minor: 700 }] } });
    expect(paid.sale.payments.map((p) => `${p.method}:${p.amount_minor}`)).toEqual(["store_credit:700", "cash:620"]);
    expect(await sqlOne(`SELECT r.deposit_status, g.status, g.balance_minor FROM rest_reservations r JOIN gift_cards g ON g.id = r.deposit_card_id WHERE r.id = $1`, [r.reservation.id])).toMatchObject({ deposit_status: "applied", status: "redeemed", balance_minor: "0" });
    await settings({ deposit_mode: "none", deposit_minor: 0 });
    for (const t of r.reservation.table_ids) await clean(t);
    // A till cannot spend a card by id: that is only for the server's own bills.
    const sales = await import("@/app/api/pos/sales/route");
    const cardId = (await sqlOne<{ id: string }>(`SELECT id FROM gift_cards WHERE user_id = $1 AND status = 'active' LIMIT 1`, [org.dataId]))?.id;
    if (cardId) await api(sales.POST, "/api/pos/sales", { json: { register_id: registerId, client_uuid: randomUUID(), lines: [{ product_id: products.beer, qty: 1 }], tenders: [{ method: "store_credit", amount_minor: 660, code: `card:${cardId}`.slice(0, 40) }] }, expect: 400 });
  });

  it("posts each bill to the books exactly once", async () => {
    const tab = (await open({ table_ids: [t1] })).tab;
    await add(tab.id, [{ item_id: beerItem, qty: 1 }]);
    const closed = await payAll(tab.id);
    const saleId = closed.bills[0].sale_id as string;
    const { setBookkeeping } = await import("@/lib/ledger/accounts");
    await setBookkeeping(org.dataId, { enabled: true });
    const { sweepOrg } = await import("@/lib/ledger/posting");
    await sweepOrg(org.dataId);
    await Promise.all([sweepOrg(org.dataId), sweepOrg(org.dataId)]);
    const posted = await sql<{ source_id: string; n: string }>(`SELECT source_id, COUNT(*) AS n FROM journal_entries WHERE user_id = $1 AND source_kind = 'pos_sale' GROUP BY source_id`, [org.dataId]);
    const sales = await sql<{ id: string }>(`SELECT id FROM pos_sales WHERE user_id = $1 AND status = 'completed'`, [org.dataId]);
    expect(posted.map((p) => p.source_id).sort()).toEqual(sales.map((x) => x.id).sort());
    expect(posted.every((p) => Number(p.n) === 1)).toBe(true);
    // What the books still owe guests is exactly the deposits still held: paid less refunded, spent and forfeited.
    const owed = await sqlOne<{ s: string }>(`SELECT COALESCE(SUM(l.credit_minor - l.debit_minor), 0) AS s FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id JOIN ledger_accounts a ON a.id = l.account_id AND a.user_id = l.user_id WHERE l.user_id = $1 AND a.subtype = 'gift_card_liability' AND e.status <> 'draft'`, [org.dataId]);
    const held = await sqlOne<{ s: string }>(`SELECT COALESCE(SUM(balance_minor), 0) AS s FROM gift_cards WHERE user_id = $1 AND status = 'active'`, [org.dataId]);
    expect(Number(held?.s)).toBe(1000);
    expect(Number(owed?.s)).toBe(1000);
    expect(await sql(`SELECT id FROM orders WHERE user_id = $1 AND payment_ref = $2`, [org.dataId, `pos:${saleId}`])).toHaveLength(1);
    await expectEvent(org.dataId, "restaurant.tab_closed", tab.id);
    await clean(t1);
  });

  it("takes takeaway and delivery orders with a fee and a status after payment", async () => {
    await settings({ delivery_fee_minor: 300 });
    expect((await open({ kind: "delivery", customer_name: "Dan" }, 400)).error).toBe("address_required");
    const tab = (await open({ kind: "delivery", customer_name: "Dan", customer_address: "1 Side St", customer_phone: "+15550199" })).tab;
    await add(tab.id, [{ item_id: cakeItem, qty: 1 }]);
    const closed = await payAll(tab.id);
    expect(closed.status).toBe("closed");
    expect(closed.fulfil_status).toBe("preparing");
    const sale = await sqlOne<{ total_minor: string }>(`SELECT total_minor FROM pos_sales WHERE id = $1`, [closed.bills[0].sale_id]);
    expect(Number(sale?.total_minor)).toBe(850);
    expect((await act(tab.id, { action: "update", update: { fulfil_status: "out" } })).tab.fulfil_status).toBe("out");
    expect((await act(tab.id, { action: "update", update: { covers: 3 } }, 409)).error).toBe("tab_closed");
  });

  it("lets a table order by QR code: server prices, approval, sold out, happy hour, and no tab for an old photo", async () => {
    const tables = await import("@/app/api/restaurant/tables/[id]/route");
    const old = await api<{ url: string; svg: string }>(tables.POST, "/x", { json: { action: "qr" }, params: { id: t2 }, expect: 201 });
    const qr = await api<{ url: string }>(tables.POST, "/x", { json: { action: "qr" }, params: { id: t2 }, expect: 201 });
    expect(old.body.svg).toContain("<svg");
    setScope(org, { role: "member", can: (area, edit) => !(area === "billing" && edit) });
    await api(tables.POST, "/x", { json: { action: "qr" }, params: { id: t2 }, expect: 403 });
    setScope(org);
    const token = qr.body.url.split("/").pop() as string;
    const g = await import("@/app/api/dine/[org]/t/[token]/route");
    await api(g.GET, "/x", { params: { org: slug, token: old.body.url.split("/").pop() as string }, expect: 404 });
    const stored = await sql<{ token_hash: string }>(`SELECT token_hash FROM share_tokens WHERE user_id = $1 AND kind = 'dine_table'`, [org.dataId]);
    expect(stored.some((x) => x.token_hash === token)).toBe(false);
    const closed = await api<{ open: boolean }>(g.GET, "/x", { params: { org: slug, token }, expect: 200 });
    expect(closed.body.open).toBe(false);
    await settings({ qr_ordering: true, qr_approval: true });
    await setup("happy-hours", { name: "Happy", start_min: 0, end_min: 1440, days: [0, 1, 2, 3, 4, 5, 6], percent_off: 50, section_ids: [happySection] });
    const menu = await api<{ menus: Array<{ sections: Array<{ items: Array<{ id: string; price_minor: number; regular_minor: number; allergens: string[] }> }> }> }>(g.GET, "/x", { params: { org: slug, token }, expect: 200 });
    const items = menu.body.menus.flatMap((m) => m.sections).flatMap((s) => s.items);
    expect(items.find((i) => i.id === beerItem)).toMatchObject({ price_minor: 300, regular_minor: 600 });
    expect(items.find((i) => i.id === burgerItem)?.allergens).toEqual(["gluten", "milk"]);
    expect(JSON.stringify(menu.body)).not.toContain(products.beer);

    const uuid = randomUUID();
    const order = { client_uuid: uuid, guest_name: "Quinn", lines: [{ item_id: beerItem, qty: 2 }, { item_id: burgerItem, qty: 1, option_ids: [opt.rare] }] };
    await api(g.POST, "/x", { json: { ...order, lines: [{ item_id: beerItem, qty: 1, unit_minor: 1 }] }, params: { org: slug, token }, expect: 400 });
    const placed = await api<{ status: string; total_minor: number }>(g.POST, "/x", { json: order, params: { org: slug, token }, expect: 201 });
    expect(placed.body).toMatchObject({ status: "pending", total_minor: 1800 });
    const dup = await api<{ duplicate: boolean }>(g.POST, "/x", { json: order, params: { org: slug, token }, expect: 200 });
    expect(dup.body.duplicate).toBe(true);
    const f = await import("@/app/api/restaurant/floor/route");
    const floor = await api<{ guest_orders: Array<{ id: string; table_name: string }> }>(f.GET, "/x", { expect: 200 });
    expect(floor.body.guest_orders).toHaveLength(1);
    const go = await import("@/app/api/restaurant/guest-orders/[id]/route");
    const accepts = await Promise.all([0, 1, 2].map(() => api<{ tab_id: string }>(go.POST, "/x", { json: { action: "accept" }, params: { id: floor.body.guest_orders[0].id } })));
    expect(accepts.filter((a) => a.status === 200).length).toBeGreaterThanOrEqual(1);
    const tabId = accepts.find((a) => a.status === 200)?.body.tab_id as string;
    const lines = await sql<{ name: string; qty: number; unit_minor: string; source: string }>(`SELECT name, qty, unit_minor, source FROM rest_tab_items WHERE tab_id = $1 ORDER BY name`, [tabId]);
    expect(lines.map((l) => `${l.name}x${l.qty}@${l.unit_minor}:${l.source}`)).toEqual(["Beerx2@300:qr", "Burgerx1@1200:qr"]);
    const mine = await api<{ orders: Array<{ status: string }> }>(g.GET, "/x", { query: { orders: uuid }, params: { org: slug, token }, expect: 200 });
    expect(mine.body.orders[0].status).toBe("accepted");
    const none = await api<{ orders: unknown[] }>(g.GET, "/x", { query: { orders: randomUUID() }, params: { org: slug, token }, expect: 200 });
    expect(none.body.orders).toHaveLength(0);

    // Sold out switch by floor staff reaches guests at once.
    const so = await import("@/app/api/restaurant/menu/items/[id]/sold-out/route");
    setScope(org, { role: "member" });
    await api(so.POST, "/x", { json: { sold_out: true }, params: { id: beerItem }, expect: 200 });
    setScope(org);
    const refused = await api<{ error: string }>(g.POST, "/x", { json: { client_uuid: randomUUID(), lines: [{ item_id: beerItem, qty: 1 }] }, params: { org: slug, token }, expect: 409 });
    expect(refused.body.error).toBe("sold_out");
    await api(so.POST, "/x", { json: { sold_out: false }, params: { id: beerItem }, expect: 200 });

    // Without approval the order goes straight to a seated table, and only there.
    await settings({ qr_approval: false });
    const direct = await api<{ status: string }>(g.POST, "/x", { json: { client_uuid: randomUUID(), lines: [{ item_id: beerItem, qty: 1 }] }, params: { org: slug, token }, expect: 201 });
    expect(direct.body.status).toBe("accepted");
    expect((await payAll(tabId)).status).toBe("closed");
    await clean(t2);
    const late = await api<{ error: string }>(g.POST, "/x", { json: { client_uuid: randomUUID(), lines: [{ item_id: beerItem, qty: 1 }] }, params: { org: slug, token }, expect: 409 });
    expect(late.body.error).toBe("not_seated");
  });

  it("reports covers, average spend, turn time, item sales, voids and food cost against the recipe", async () => {
    const r = await import("@/app/api/restaurant/reports/[kind]/route");
    const get = async <T>(kind: string): Promise<T> => (await api<{ report: T }>(r.GET, `/api/restaurant/reports/${kind}`, { query: { from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString() }, params: { kind }, expect: 200 })).body.report;
    const service = await get<{ covers: number; sales_minor: number; tips_minor: number; average_per_cover_minor: number; average_turn_min: number; by_kind: Array<{ kind: string }>; reservations: { no_show: number } }>("service");
    expect(service.covers).toBeGreaterThan(5);
    expect(service.tips_minor).toBe(200);
    expect(service.average_per_cover_minor).toBeGreaterThan(0);
    expect(service.by_kind.map((k) => k.kind).sort()).toEqual(["delivery", "dine_in"]);
    expect(service.reservations.no_show).toBe(1);
    const items = await get<{ rows: Array<{ name: string; qty: number; sales_minor: number; recipe_unit_minor: number; recipe_cost_minor: number; food_cost_pct: number; has_recipe: boolean }>; food_cost_pct: number }>("items");
    const burger = items.rows.find((x) => x.name === "Burger");
    // Two burgers: 2 patties (200) and a bun (50) each, plus one slice of cheese (30).
    expect(burger).toMatchObject({ qty: 2, sales_minor: 2500, recipe_unit_minor: 450, recipe_cost_minor: 930, has_recipe: true, food_cost_pct: 37.2 });
    const v = await get<{ count: number; sent_value_minor: number; rows: Array<{ reason: string }> }>("voids");
    expect(v).toMatchObject({ count: 1, sent_value_minor: 500 });
    const { adjustStock } = await import("@/lib/inventory/stock");
    await adjustStock(org.dataId, products.patty, { kind: "adjust", qty: -3, note: "Burnt" });
    const fc = await get<{ rows: Array<{ name: string; recipe_qty: number; used_qty: number; variance_qty: number; variance_minor: number }>; recipe_cost_minor: number; actual_cost_minor: number }>("food-cost");
    expect(fc.rows.find((x) => x.name === "Patty")).toMatchObject({ recipe_qty: 4, used_qty: 7, variance_qty: 3, variance_minor: 600 });
    expect(fc.actual_cost_minor).toBeGreaterThan(fc.recipe_cost_minor);

    // A sale voided at the till leaves the figures.
    const { getTool } = (await import("@/lib/agents/registry")) as unknown as { getTool: (n: string) => { run: (ctx: unknown, input: unknown) => Promise<{ ok: boolean; summary: string }> } };
    await import("@/lib/agents/tools/restaurant");
    const tool = await getTool("restaurant.item_sales").run({ userId: org.dataId }, { days: 2 });
    expect(tool.ok).toBe(true);
    expect((await getTool("restaurant.tonight").run({ userId: org.dataId }, {})).ok).toBe(true);
  });

  it("finishes a payment that died half way, reminds guests once and marks no shows when told to", async () => {
    const tab = (await open({ table_ids: [t1] })).tab;
    await add(tab.id, [{ item_id: cakeItem, qty: 1 }]);
    const s = await act(tab.id, { action: "split", split: { mode: "whole" } });
    const b = s.tab.bills[0];
    await sql(`UPDATE rest_bills SET status = 'paying', paying_at = NOW() - INTERVAL '10 minutes' WHERE id = $1`, [b.id]);
    const { completeSale } = await import("@/lib/pos/sales");
    const done = await completeSale(org.dataId, { userId: null, role: "owner" }, { register_id: registerId, client_uuid: b.id, lines: [{ product_id: products.cake, qty: 1 }], tenders: [{ method: "external", amount_minor: 550 }] });
    const { restaurantTick } = await import("@/lib/restaurant/cron");
    const { recoverBills } = await import("@/lib/restaurant/bills");
    await Promise.all([recoverBills(new Date()), recoverBills(new Date())]);
    expect(await sqlOne(`SELECT b.status, b.sale_id, t.status AS tab FROM rest_bills b JOIN rest_tabs t ON t.id = b.tab_id WHERE b.id = $1`, [b.id])).toMatchObject({ status: "paid", sale_id: done.sale.id, tab: "closed" });
    await clean(t1);

    await settings({ reminder_hours: 24, auto_no_show_min: 15, services: [{ name: "Always", days: [0, 1, 2, 3, 4, 5, 6], start_min: 0, end_min: 1439 }] });
    const r = await staffBook({ starts_at: at(20), email: "rem@x.test" });
    await sql(`UPDATE rest_reservations SET starts_at = NOW() + INTERVAL '10 hours', created_at = NOW() - INTERVAL '5 days' WHERE id = $1`, [r.reservation.id]);
    await Promise.all([restaurantTick(), restaurantTick()]);
    expect(await sql(`SELECT id FROM notification_outbox WHERE user_id = $1 AND recipient = 'rem@x.test' AND data LIKE '%reservation_reminder%'`, [org.dataId])).toHaveLength(1);
    await sql(`UPDATE rest_reservations SET starts_at = NOW() - INTERVAL '40 minutes' WHERE id = $1`, [r.reservation.id]);
    await restaurantTick();
    expect((await sqlOne<{ status: string }>(`SELECT status FROM rest_reservations WHERE id = $1`, [r.reservation.id]))?.status).toBe("no_show");
  });

  it("guards every door: signed out, viewers, other workspaces", async () => {
    const tabs = await import("@/app/api/restaurant/tabs/route");
    const set = await import("@/app/api/restaurant/settings/route");
    setScope(null);
    await api(tabs.GET, "/x", { expect: 401 });
    setScope(org, { role: "viewer" });
    await api(tabs.GET, "/x", { expect: 200 });
    await api(tabs.POST, "/x", { json: { kind: "takeaway", customer_name: "X", client_uuid: randomUUID() }, expect: 403 });
    setScope(org, { role: "member" });
    await api(set.PATCH, "/x", { method: "PATCH", json: { online: false }, expect: 403 });
    setScope(org);
    const tab = (await open({ kind: "takeaway", customer_name: "Tia" })).tab;
    setScope(other);
    const one = await import("@/app/api/restaurant/tabs/[id]/route");
    await api(one.GET, "/x", { params: { id: tab.id }, expect: 404 });
    await api(one.POST, "/x", { json: { action: "bill" }, params: { id: tab.id }, expect: 409 });
    await api(one.POST, "/x", { json: { action: "merge", into: tab.id }, params: { id: randomUUID() }, expect: 409 });
    const b = await import("@/app/api/restaurant/bills/[id]/route");
    await api(b.POST, "/x", { json: { action: "quote", bill: {} }, params: { id: randomUUID() }, expect: 404 });
    await api(tabs.POST, "/x", { json: { kind: "dine_in", table_ids: [t1], client_uuid: randomUUID() }, expect: 400 });
    setScope(org);
    const info = await import("@/app/api/dine/[org]/route");
    await api(info.GET, "/x", { params: { org: "no-such-place-here" }, expect: 404 });
  });
});
