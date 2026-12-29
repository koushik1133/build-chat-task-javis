/** What one visitor may take from a business without paying: free tickets, shop stock, tables, and emails to strangers. */
import { randomUUID } from "crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));

const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
const from = (address: string) => ({ "x-forwarded-for": address });

describeDb("limits for visitors", () => {
  let org: TestOrg;
  beforeAll(async () => {
    org = await createTestOrg("limits");
    setScope(org);
  });
  beforeEach(async () => (await import("@/lib/request-limits")).resetRateLimits());
  afterAll(async () => {
    setScope(null);
    await cleanupDataIds([org.dataId]);
  });

  /* ---------------- tickets ---------------- */

  const event = async (price_minor: number) => {
    const events = await import("@/app/api/ticketing/events/route");
    const types = await import("@/app/api/ticketing/events/[id]/ticket-types/route");
    const status = await import("@/app/api/ticketing/events/[id]/status/route");
    const ev = (await api<{ event: { id: string; slug: string } }>(events.POST, "x", { json: { title: `Fair ${randomUUID().slice(0, 6)}`, starts_at: hours(48), ends_at: hours(50), timezone: "UTC", capacity: 500, currency: "USD" }, expect: 201 })).body.event;
    const tt = (await api<{ ticket_type: { id: string } }>(types.POST, "x", { json: { name: "Entry", price_minor, quantity: 500, max_per_order: 20 }, params: { id: ev.id }, expect: 201 })).body.ticket_type;
    await api(status.POST, "x", { json: { action: "publish" }, params: { id: ev.id }, expect: 200 });
    const params = { org: org.slug, slug: ev.slug };
    const hold = async (qty: number, address: string) => {
      const route = await import("@/app/api/ticketing/public/[org]/[slug]/hold/route");
      return (await api<{ hold_token: string }>(route.POST, "x", { json: { lines: [{ ticket_type_id: tt.id, qty }] }, params, headers: from(address), expect: 201 })).body.hold_token;
    };
    const checkout = async (hold_token: string, email: string, address: string, attendees?: Array<{ name: string; email: string }>) => {
      const route = await import("@/app/api/ticketing/public/[org]/[slug]/checkout/route");
      return api<{ error?: string; tickets_url: string; pay_url: string | null }>(route.POST, "x", { json: { hold_token, name: "Guest", email, ...(attendees ? { attendees: { [tt.id]: attendees } } : {}) }, params, headers: from(address) });
    };
    return { ev, hold, checkout };
  };

  it("caps free tickets per email and per network, also for orders sent together; paid orders are not capped", async () => {
    const { ev, hold, checkout } = await event(0);
    const a = ip();
    expect((await checkout(await hold(8, a), "one@x.test", a)).status).toBe(201);
    const more = await checkout(await hold(8, a), "ONE@x.test", a);
    expect([more.status, more.body.error]).toEqual([409, "free_ticket_limit"]);
    // Two at once for one address: together over the cap, so one of them is refused.
    const b = [ip(), ip()];
    const pair = await Promise.all((await Promise.all(b.map((x) => hold(6, x)))).map((h, i) => checkout(h, "two@x.test", b[i])));
    expect(pair.map((r) => r.status).sort()).toEqual([201, 409]);
    // One network, a new name every time.
    const c = ip();
    const out: number[] = [];
    for (let i = 0; i < 4; i++) out.push((await checkout(await hold(20, c), `n${i}@x.test`, c)).status);
    expect(out).toEqual([201, 201, 201, 409]);
    const refused = await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM orders WHERE user_id = $1 AND customer_email = 'n3@x.test'`, [org.dataId]);
    expect(Number(refused?.n)).toBe(0);
    expect(Number((await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM event_tickets WHERE event_id = $1`, [ev.id]))?.n)).toBe(8 + 6 + 60);

    const paid = await event(1000);
    const d = ip();
    for (let i = 0; i < 3; i++) expect((await paid.checkout(await paid.hold(8, d), "payer@x.test", d)).status).toBe(201);
  });

  it("a paid buyer always gets the tickets; the seventh email to a stranger is left out; a refused transfer changes nothing", async () => {
    const { ev, hold, checkout } = await event(1000);
    const { markEventOrderPaid } = await import("@/lib/ticketing/checkout");
    let link = "";
    for (let i = 0; i < 7; i++) {
      const a = ip();
      const r = await checkout(await hold(1, a), "buyer@x.test", a, [{ name: "Victim", email: "victim@x.test" }]);
      expect(r.status).toBe(201);
      link = r.body.tickets_url;
      const o = await sqlOne<{ id: string }>(`SELECT id FROM orders WHERE user_id = $1 AND customer_email = 'buyer@x.test' AND status = 'pending_payment'`, [org.dataId]);
      await markEventOrderPaid(org.dataId, String(o?.id), "test");
    }
    const mails = async (who: string) => (await sql(`SELECT id FROM notification_outbox WHERE user_id = $1 AND recipient = $2`, [org.dataId, who])).length;
    expect(await mails("buyer@x.test")).toBe(7);
    expect(await mails("victim@x.test")).toBe(6);

    const ticket = await sqlOne<{ id: string }>(`SELECT id FROM event_tickets WHERE event_id = $1 ORDER BY created_at DESC LIMIT 1`, [ev.id]);
    const t = await import("@/app/api/ticketing/t/[token]/route");
    const token = link.split("/tickets/")[1].split("?")[0];
    await api(t.POST, "x", { json: { ticket_id: ticket?.id, name: "V", email: "victim@x.test" }, params: { token }, headers: from(ip()), expect: 429 });
    expect((await sqlOne<{ status: string }>(`SELECT status FROM event_tickets WHERE id = $1`, [ticket?.id]))?.status).toBe("valid");
    expect(await mails("victim@x.test")).toBe(6);
  });

  /* ---------------- shop ---------------- */

  it("one visitor cannot hold the shop's stock with unpaid orders, even sent together", async () => {
    const { createProduct } = await import("@/lib/inventory/products");
    const settings = await import("@/lib/storefront/settings");
    await settings.updateStorefront(org.dataId, { enabled: true, collect_shipping: false, currency: "USD" });
    const slug = (await settings.getStorefront(org.dataId)).slug;
    const product = await createProduct(org.dataId, { name: "Mug", sku: `M-${randomUUID().slice(0, 6)}`, kind: "product", unit: "each", unit_price_minor: 1000, cost_minor: 100, currency: "USD", tax_rate_bp: 0, track_stock: true, stock_on_hand: 200, reorder_point: 0, active: true });
    const sp = await import("@/app/api/storefront/products/route");
    await api(sp.PUT, "x", { method: "PUT", json: { product_id: product.id, visible: true, sort: 1 }, expect: 200 });
    const pub = await settings.resolveStorefrontBySlug(slug);
    if (!pub) throw new Error("shop not found");
    const { createOrderFromCart } = await import("@/lib/storefront/checkout");
    const { shopClientKey } = await import("@/lib/storefront/visitor-cap");
    const buy = async (address: string, email: string, qty = 1) => {
      const id = randomUUID();
      await sql(`INSERT INTO carts (id, user_id, token_hash, items, expires_at) VALUES ($1, $2, $3, $4, NOW() + INTERVAL '1 day')`, [id, org.dataId, id, JSON.stringify([{ product_id: product.id, qty }])]);
      const cart = await sqlOne(`SELECT * FROM carts WHERE id = $1`, [id]);
      return createOrderFromCart(pub, cart as unknown as Parameters<typeof createOrderFromCart>[1], { name: "V", email }, { ip: address });
    };
    const open = async () => Number((await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM orders WHERE user_id = $1 AND channel IS NULL AND status = 'pending_payment'`, [org.dataId]))?.n);
    const a = ip();
    const race = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => buy(a, `r${i}@x.test`)));
    expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    for (const r of race) if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "too_many_unpaid" });
    expect(await open()).toBe(3);
    // Another visitor is not affected; paid and expired orders do not count.
    await buy(ip(), "r0@x.test");
    const mine = await sql<{ id: string }>(`SELECT id FROM orders WHERE user_id = $1 AND client_key = $2 ORDER BY id`, [org.dataId, shopClientKey(org.dataId, a)]);
    await sql(`UPDATE orders SET status = 'paid' WHERE id = $1`, [mine[0].id]);
    await buy(a, "again@x.test");
    await expect(buy(a, "again@x.test")).rejects.toMatchObject({ code: "too_many_unpaid" });
    await sql(`UPDATE orders SET created_at = NOW() - INTERVAL '3 hours' WHERE id = $1`, [mine[1].id]);
    await buy(a, "later@x.test");
    // Units count too: a second full cart of the same product is refused.
    const b = ip();
    await buy(b, "big@x.test", 20);
    await expect(buy(b, "big2@x.test", 20)).rejects.toMatchObject({ code: "too_many_unpaid" });
  });

  /* ---------------- tables ---------------- */

  it("a guest has at most three upcoming online reservations; a repeat still answers and staff are not limited", async () => {
    const setup = await import("@/app/api/restaurant/setup/[entity]/route");
    const set = await import("@/app/api/restaurant/settings/route");
    await api(set.PATCH, "/x", { method: "PATCH", json: { online: true, services: [{ name: "Dinner", days: [0, 1, 2, 3, 4, 5, 6], start_min: 17 * 60, end_min: 21 * 60 }], slot_minutes: 30, min_notice_min: 0 }, expect: 200 });
    await api(setup.POST, "/x", { json: { name: "T1", seats: 2 }, params: { entity: "tables" }, expect: 201 });
    const { book } = await import("@/lib/restaurant/reservations");
    const at = (days: number) => {
      const d = new Date(Date.now() + days * 86_400_000);
      d.setUTCHours(18, 0, 0, 0);
      return d.toISOString();
    };
    const one = (days: number, extra: Partial<Parameters<typeof book>[1]> = {}, source: "online" | "staff" = "online") => book(org.dataId, { name: "Gia", email: "gia@x.test", phone: "+1 555 010 2030", party: 2, starts_at: at(days), client_uuid: randomUUID(), ...extra }, { source });
    const uuid = randomUUID();
    const first = await one(2, { client_uuid: uuid });
    const rest = await Promise.allSettled([3, 4, 5, 6].map((d) => one(d)));
    expect(rest.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    for (const r of rest) if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "too_many_reservations", status: 409 });
    await expect(one(8, { email: "other@x.test", phone: "1 (555) 010-2030" })).rejects.toMatchObject({ code: "too_many_reservations" });
    const again = await one(2, { client_uuid: uuid });
    expect([again.duplicate, again.reservation.id]).toEqual([true, first.reservation.id]);
    expect((await one(9, {}, "staff")).reservation.status).toBe("booked");
  });

  /* ---------------- crew links ---------------- */

  it("a link for one person shows and changes only their own and unassigned bookings and tasks", async () => {
    const { dayRangeInTz, getCrewDay, runCrewAction } = await import("@/lib/crew");
    const mk = async (name: string, login: boolean) => {
      const member = login ? randomUUID() : null;
      const user = `itest-${randomUUID()}`;
      if (member) await sql(`INSERT INTO memberships (id, org_id, user_id, role, status, accepted_at) VALUES ($1, $2, $3, 'member', 'active', NOW())`, [member, org.orgId, user]);
      const id = randomUUID();
      await sql(`INSERT INTO staff_profiles (id, user_id, membership_id, display_name, employment_type, hourly_rate_minor, currency, weekly_hours, skills, active) VALUES ($1, $2, $3, $4, 'full_time', 0, 'USD', 40, '[]', TRUE)`, [id, org.dataId, member, name]);
      return { id, user };
    };
    const [ann, ben, noLogin] = [await mk("Ann", true), await mk("Ben", true), await mk("Cas", false)];
    const task = async (title: string, assignee: string | null) => String((await sqlOne<{ id: string }>(`INSERT INTO tasks (user_id, title, assignee_id) VALUES ($1, $2, $3) RETURNING id::text AS id`, [org.dataId, title, assignee]))?.id);
    const start = new Date(dayRangeInTz("UTC").start.getTime() + 12 * 3_600_000);
    const booking = async (name: string, staff: string | null) => {
      const id = randomUUID();
      await sql(`INSERT INTO bookings (id, user_id, calendar_id, name, email, starts_at, ends_at, status, source, cancel_token_hash, staff_id) VALUES ($1, $2, 'c', $3, 'x@x.test', $4, $5, 'confirmed', 'manual', $1, $6)`, [id, org.dataId, name, start.toISOString(), new Date(start.getTime() + 3_600_000).toISOString(), staff]);
      return id;
    };
    const tasks = { ann: await task("ann task", ann.user), ben: await task("ben task", ben.user), free: await task("free task", null) };
    const books = { ann: await booking("ann booking", ann.id), ben: await booking("ben booking", ben.id), free: await booking("free booking", null) };
    const link = (staff_id: string | null) => ({ id: randomUUID(), user_id: org.dataId, kind: "crew", entity_id: org.orgId, label: "L", staff_id }) as unknown as Parameters<typeof getCrewDay>[0];
    const seen = async (staff: string | null) => {
      const d = await getCrewDay(link(staff), "UTC");
      return [d.tasks.map((t) => t.title).sort(), d.bookings.map((b) => b.name).sort()];
    };
    expect(await seen(ann.id)).toEqual([["ann task", "free task"], ["ann booking", "free booking"]]);
    expect(await seen(noLogin.id)).toEqual([["free task"], ["free booking"]]);
    expect(await seen(null)).toEqual([["ann task", "ben task", "free task"], ["ann booking", "ben booking", "free booking"]]);
    await expect(runCrewAction(link(ann.id), { action: "complete_task", taskId: tasks.ben })).rejects.toMatchObject({ status: 404 });
    await expect(runCrewAction(link(ann.id), { action: "add_note", note: "x", bookingId: books.ben })).rejects.toMatchObject({ status: 404 });
    expect((await sqlOne<{ notes: string | null }>(`SELECT notes FROM bookings WHERE id = $1`, [books.ben]))?.notes ?? null).toBeNull();
    await runCrewAction(link(ann.id), { action: "complete_task", taskId: tasks.ann });
    await runCrewAction(link(ann.id), { action: "add_note", note: "x", bookingId: books.free });
    await runCrewAction(link(null), { action: "complete_task", taskId: tasks.ben });
  });
});
