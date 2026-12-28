/**
 * Phase 14 access findings, as regressions: class credits need the owner's emailed confirmation and the
 * public form never tells whether one exists; careers applications never change a candidate on file; holds
 * per client are capped under a race; pay is hidden on the shop floor; nobody grades their own work; ticket
 * and application emails follow the recipient's language.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { api, BASE, call, cleanupDataIds, createTestOrg, describeDb, req, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

async function mail(dataId: string, recipient: string, marker: string): Promise<{ subject: string; body: string }> {
  const m = await sqlOne<{ subject: string; body: string }>(`SELECT subject, body FROM notification_outbox WHERE user_id = $1 AND recipient = $2 AND data LIKE $3 ORDER BY created_at DESC, id DESC LIMIT 1`, [dataId, recipient, `%${marker}"%`]);
  if (!m) throw new Error(`no ${marker} mail for ${recipient}`);
  return m;
}
const confirmOf = (body: string) => {
  const m = /confirm=([A-Za-z0-9_-]+)/.exec(body);
  if (!m) throw new Error("no confirm link");
  return m[1];
};

describeDb("security 14: access", () => {
  let org: TestOrg;

  beforeAll(async () => {
    org = await createTestOrg("sec14-access");
    setScope(org);
    const cal = await import("@/app/api/calendar/route");
    await api(cal.PATCH, "/api/calendar", { method: "PATCH", json: { timezone: "UTC", rules: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_minute: 0, end_minute: 1440 })) }, expect: 200 });
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  /* ---------------- class credits ---------------- */

  let seq = 0;
  async function classType(requiresPayment: boolean): Promise<string> {
    const slug = `class-${++seq}-${randomUUID().slice(0, 6)}`;
    const bt = await import("@/app/api/calendar/booking-types/route");
    const t = await api<{ type: { id: string } }>(bt.POST, "/api/calendar/booking-types", { json: { name: "Pilates", slug, duration_minutes: 60, min_notice_minutes: 0, max_days_ahead: 60 }, expect: 201 });
    const cfg = await import("@/app/api/scheduling/booking-types/[id]/config/route");
    await api(cfg.PUT, "x", { method: "PUT", json: { requires_payment: requiresPayment }, params: { id: t.body.type.id }, expect: 200 });
    return t.body.type.id;
  }
  async function session(typeId: string, capacity = 5): Promise<string> {
    const sessions = await import("@/app/api/scheduling/sessions/route");
    return (await api<{ session: { id: string } }>(sessions.POST, "x", { json: { booking_type_id: typeId, starts_at: hours(30 + ++seq * 3), capacity }, expect: 201 })).body.session.id;
  }
  async function contactWithPack(email: string, credits: number, phone: string | null = null): Promise<{ contactId: string; packId: string }> {
    const contactId = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, phone, tags, lifecycle) VALUES ($1, $2, 'general', 'Pack Holder', $3, $4, '[]', 'customer')`, [contactId, org.dataId, email, phone]);
    const packs = await import("@/app/api/scheduling/packs/route");
    const p = await api<{ pack: { id: string } }>(packs.POST, "x", { json: { contact_id: contactId, sessions: credits }, expect: 201 });
    return { contactId, packId: p.body.pack.id };
  }
  const left = async (packId: string) => Number((await sqlOne<{ remaining: number }>(`SELECT remaining FROM session_packs WHERE id = $1`, [packId]))?.remaining);
  const book = async (session_id: string, name: string, email: string, extra: Record<string, unknown> = {}) => {
    const pub = await import("@/app/api/book/[org]/classes/route");
    return call<Record<string, unknown>>(pub.POST, req(`/api/book/${org.slug}/classes`, { json: { session_id, name, email, ...extra } }), { org: org.slug });
  };
  const confirm = async (token: string) => {
    const route = await import("@/app/api/book/[org]/classes/confirm/route");
    return call<{ error?: string; seat?: { id: string; usedCredit: boolean }; credit?: { applied: boolean } }>(route.POST, req(`/api/book/${org.slug}/classes/confirm`, { json: { token } }), { org: org.slug });
  };

  it("a pay-first class answers identically with and without a credit, books nothing and spends nothing", async () => {
    const email = `holder-${randomUUID().slice(0, 6)}@example.test`;
    const stranger = `stranger-${randomUUID().slice(0, 6)}@example.test`;
    const { packId } = await contactWithPack(email, 1);
    const s = await session(await classType(true));
    const a = await book(s, "Mallory", email);
    const b = await book(s, "Mallory", stranger);
    expect([a.status, a.body]).toEqual([b.status, b.body]);
    expect(a.status).toBe(202);
    // A repeat and a request for someone already seated look the same too.
    expect((await book(s, "Mallory", email)).body).toEqual(a.body);
    expect(await left(packId)).toBe(1);
    expect(await sql(`SELECT id FROM class_bookings WHERE session_id = $1`, [s])).toHaveLength(0);
    // Same wording to both inboxes; only the link differs.
    const strip = (t: string) => t.replace(/confirm=[\w-]+/, "confirm=X");
    expect(strip((await mail(org.dataId, email, "class.confirm")).body)).toBe(strip((await mail(org.dataId, stranger, "class.confirm")).body));
    // Only a hash is stored.
    const token = confirmOf((await mail(org.dataId, email, "class.confirm")).body);
    expect(await sql(`SELECT id FROM class_confirmations WHERE token_hash = $1`, [token])).toHaveLength(0);

    // Opening the link (GET) changes nothing; confirming it spends exactly one credit, even when pressed twice at once.
    const route = await import("@/app/api/book/[org]/classes/confirm/route");
    await call(route.GET, req(`/api/book/${org.slug}/classes/confirm`, { query: { token } }), { org: org.slug }, 200);
    expect(await left(packId)).toBe(1);
    const both = await Promise.all([confirm(token), confirm(token)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 410]);
    expect(both.find((r) => r.status === 201)?.body.seat?.usedCredit).toBe(true);
    expect(await left(packId)).toBe(0);
    expect(await sql(`SELECT id FROM class_bookings WHERE session_id = $1 AND status = 'booked'`, [s])).toHaveLength(1);
    expect((await confirm(token)).status).toBe(410);
    // No credit: the owner of that inbox is told, no seat is taken, and the link still works later.
    const t2 = confirmOf((await mail(org.dataId, stranger, "class.confirm")).body);
    expect((await confirm(t2)).body.error).toBe("payment_required");
    expect(Number((await sqlOne<{ booked_count: number }>(`SELECT booked_count FROM class_sessions WHERE id = $1`, [s]))?.booked_count)).toBe(1);
    expect((await confirm(t2)).body.error).toBe("payment_required");
  });

  it("links expire, belong to one workspace, and never cross to a contact matched by phone", async () => {
    const victim = `victim-${randomUUID().slice(0, 6)}@example.test`;
    const { packId } = await contactWithPack(victim, 1, "+15550001111");
    const s = await session(await classType(true));
    // The attacker gives their own inbox and the victim's phone: the contact matches by phone, the credit must not.
    const attacker = `attacker-${randomUUID().slice(0, 6)}@example.test`;
    expect((await book(s, "Attacker", attacker, { phone: "+15550001111" })).status).toBe(202);
    expect((await confirm(confirmOf((await mail(org.dataId, attacker, "class.confirm")).body))).body.error).toBe("payment_required");
    expect(await left(packId)).toBe(1);

    await book(s, "Victim", victim);
    const token = confirmOf((await mail(org.dataId, victim, "class.confirm")).body);
    const other = await createTestOrg("sec14-other");
    const route = await import("@/app/api/book/[org]/classes/confirm/route");
    expect((await call(route.POST, req(`/api/book/${other.slug}/classes/confirm`, { json: { token } }), { org: other.slug })).status).toBe(404);
    await cleanupDataIds([other.dataId]);
    await sql(`UPDATE class_confirmations SET expires_at = NOW() - INTERVAL '1 minute' WHERE user_id = $1 AND email = $2`, [org.dataId, victim]);
    expect((await confirm(token)).status).toBe(410);
    expect(await left(packId)).toBe(1);
  });

  it("a class that needs no payment is booked at once, but its credit also waits for the emailed link", async () => {
    const email = `regular-${randomUUID().slice(0, 6)}@example.test`;
    const { packId } = await contactWithPack(email, 1);
    const s = await session(await classType(false));
    const a = await book(s, "Regular", email);
    const b = await book(s, "Newcomer", `new-${randomUUID().slice(0, 6)}@example.test`);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(Object.keys(a.body as object).sort()).toEqual(Object.keys(b.body as object).sort());
    expect(JSON.stringify(a.body)).not.toMatch(/credit/i);
    expect(await left(packId)).toBe(1);
    const token = confirmOf((await mail(org.dataId, email, "class.confirmation")).body);
    const r = await Promise.all([confirm(token), confirm(token)]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 410]);
    expect(await left(packId)).toBe(0);
    expect(await sqlOne(`SELECT pack_id FROM class_bookings WHERE session_id = $1 AND email = $2`, [s, email])).toEqual({ pack_id: packId });
  });

  it("a waitlist offer text only goes to the contact's own number, and its claim spends by email", async () => {
    const victim = `wl-${randomUUID().slice(0, 6)}@example.test`;
    const { packId } = await contactWithPack(victim, 1, "+15550002222");
    const type = await classType(true);
    const s = await session(type, 1);
    const seats = await import("@/app/api/scheduling/sessions/[id]/seats/route");
    const staff = await api<{ seat: { id: string } }>(seats.POST, "x", { json: { name: "Staff pick", email: "staffpick@example.test", waive_payment: true }, params: { id: s }, expect: 201 });
    // The attacker queues with the victim's email and their own number.
    expect((await book(s, "Attacker", victim, { phone: "+15559998888", waitlist: true })).body).toHaveProperty("waitlist");
    const { cancelSeat } = await import("@/lib/scheduling/classes");
    await cancelSeat(org.dataId, staff.body.seat.id);
    expect(await sql(`SELECT id FROM notification_outbox WHERE user_id = $1 AND recipient = '+15559998888'`, [org.dataId])).toHaveLength(0);
    expect((await mail(org.dataId, victim, "waitlist.offer")).body).toContain("claim=");
    expect(await left(packId)).toBe(1);
  });

  /* ---------------- careers ---------------- */

  it("a careers application never changes an existing candidate; the typed details stay on the application", async () => {
    const postings = await import("@/app/api/recruiting/postings/route");
    const one = await import("@/app/api/recruiting/postings/[id]/route");
    const mk = async (title: string) => {
      const p = (await api<{ posting: { id: string; slug: string; status: string } }>(postings.POST, "x", { json: { title, description_md: "Work here", employment_type: "full_time" }, expect: 201 })).body.posting;
      if (p.status !== "open") await api(one.PATCH, "x", { method: "PATCH", json: { status: "open" }, params: { id: p.id }, expect: 200 });
      return p;
    };
    const first = await mk(`Baker ${randomUUID().slice(0, 4)}`);
    const second = await mk(`Barista ${randomUUID().slice(0, 4)}`);
    const route = await import("@/app/api/careers/[org]/[job]/apply/route");
    const email = `cand-${randomUUID().slice(0, 6)}@example.test`;
    const apply = (job: string, fields: Record<string, string>) => {
      const form = new FormData();
      for (const [k, v] of Object.entries({ email, consent: "true", ...fields })) form.set(k, v);
      return call(route.POST, new NextRequest(new URL(`/api/careers/${org.slug}/${job}/apply`, BASE), { method: "POST", body: form, headers: { "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 200) + 1}` } }), { org: org.slug, job }, 201);
    };
    await apply(first.slug, { full_name: "Real Person", phone: "+15551112222", location: "Leeds", links: "https://real.example.test" });
    const before = await sqlOne(`SELECT full_name, phone, location, links, consent_at FROM candidates WHERE user_id = $1 AND email = $2`, [org.dataId, email]);
    expect(before).toMatchObject({ full_name: "Real Person", phone: "+15551112222" });
    await sql(`INSERT INTO consent_records (id, user_id, subject_kind, subject_id, purpose, status, source, evidence, occurred_at, created_at) SELECT $1, $2, 'candidate', id, 'recruiting', 'withdrawn', 'manual', '{}', NOW(), NOW() FROM candidates WHERE user_id = $2 AND email = $3`, [randomUUID(), org.dataId, email]);

    await apply(second.slug, { full_name: "Impostor", phone: "+19990000000", location: "Nowhere", links: "https://evil.example.test" });
    await apply(second.slug, { full_name: "Impostor Again", phone: "+18880000000" }); // duplicate: hidden 409
    expect(await sqlOne(`SELECT full_name, phone, location, links, consent_at FROM candidates WHERE user_id = $1 AND email = $2`, [org.dataId, email])).toEqual(before);
    const app = await sqlOne<{ submitted_details: string; id: string }>(`SELECT id, submitted_details FROM job_applications WHERE user_id = $1 AND posting_id = $2`, [org.dataId, second.id]);
    expect(JSON.parse(app?.submitted_details ?? "{}")).toEqual({ full_name: "Impostor", phone: "+19990000000", location: "Nowhere", links: ["https://evil.example.test"] });
    const drawer = await import("@/app/api/recruiting/applications/[id]/route");
    const d = await api<{ application: { submitted_details: { full_name: string } | null; candidate_name: string } }>(drawer.GET, "x", { params: { id: app?.id ?? "" }, expect: 200 });
    expect(d.body.application).toMatchObject({ candidate_name: "Real Person", submitted_details: { full_name: "Impostor" } });
    // The unverified form did not flip the candidate's withdrawal back to granted.
    const consent = await sqlOne<{ status: string }>(`SELECT r.status FROM consent_records r JOIN candidates c ON c.id = r.subject_id WHERE r.user_id = $1 AND c.email = $2 ORDER BY r.occurred_at DESC, r.created_at DESC LIMIT 1`, [org.dataId, email]);
    expect(consent?.status).toBe("withdrawn");

    // Application email in the candidate's language.
    const es = `es-${randomUUID().slice(0, 6)}@example.test`;
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, tags, lifecycle, language) VALUES ($1, $2, 'general', 'Eva', $3, '[]', 'lead', 'es')`, [randomUUID(), org.dataId, es]);
    await apply(first.slug, { full_name: "Eva Ruiz", email: es });
    expect((await mail(org.dataId, es, "recruiting_application_received")).body).toContain("Hola, Eva:");
    expect((await mail(org.dataId, email, "recruiting_application_received")).body).toContain("Hi Real,");

    // Staff edits still update the record.
    const { upsertCandidate } = await import("@/lib/recruiting/candidates");
    await upsertCandidate(org.dataId, { full_name: "Renamed By Staff", email, links: [], source: "manual" });
    expect(await sqlOne(`SELECT full_name FROM candidates WHERE user_id = $1 AND email = $2`, [org.dataId, email])).toEqual({ full_name: "Renamed By Staff" });
  });

  /* ---------------- ticket holds ---------------- */

  it("caps open holds per client, atomically, and frees the slot on release", async () => {
    const events = await import("@/app/api/ticketing/events/route");
    const types = await import("@/app/api/ticketing/events/[id]/ticket-types/route");
    const status = await import("@/app/api/ticketing/events/[id]/status/route");
    const mkEvent = async (title: string) => {
      const ev = (await api<{ event: { id: string; slug: string } }>(events.POST, "x", { json: { title, kind: "concert", starts_at: hours(48), ends_at: hours(50), timezone: "UTC", capacity: 200, currency: "USD", venue_name: "Hall" }, expect: 201 })).body.event;
      const tt = (await api<{ ticket_type: { id: string } }>(types.POST, "x", { json: { name: "GA", price_minor: 1000, quantity: 200, max_per_order: 4 }, params: { id: ev.id }, expect: 201 })).body.ticket_type;
      await api(status.POST, "x", { json: { action: "publish" }, params: { id: ev.id }, expect: 200 });
      return { ev, tt };
    };
    const { ev, tt } = await mkEvent(`Gig ${randomUUID().slice(0, 5)}`);
    const route = await import("@/app/api/ticketing/public/[org]/[slug]/hold/route");
    const hold = (ip: string, slug = ev.slug, type = tt.id) =>
      call<{ hold_token?: string; error?: string }>(route.POST, req("x", { json: { lines: [{ ticket_type_id: type, qty: 1 }] }, headers: { "x-forwarded-for": ip } }), { org: org.slug, slug });
    const { MAX_CLIENT_HOLDS, holdClientKey } = await import("@/lib/ticketing/holds");
    const net = 1 + Math.floor(Math.random() * 250);
    const ip = `198.18.${net}.7`;
    const race = await Promise.all(Array.from({ length: MAX_CLIENT_HOLDS + 6 }, () => hold(ip)));
    expect(race.filter((r) => r.status === 201)).toHaveLength(MAX_CLIENT_HOLDS);
    expect(race.filter((r) => r.status === 429 && r.body.error === "too_many_holds")).toHaveLength(6);
    const open = await sqlOne<{ n: string; seats: string }>(`SELECT COUNT(*) AS n, (SELECT seats_taken FROM ticketed_events WHERE id = $1) AS seats FROM ticket_holds WHERE event_id = $1 AND status = 'active'`, [ev.id]);
    expect([Number(open?.n), Number(open?.seats)]).toEqual([MAX_CLIENT_HOLDS, MAX_CLIENT_HOLDS]);
    // Someone else, and the same client at another event, are unaffected.
    expect((await hold(`198.18.${net}.8`)).status).toBe(201);
    const second = await mkEvent(`Play ${randomUUID().slice(0, 5)}`);
    expect((await hold(ip, second.ev.slug, second.tt.id)).status).toBe(201);
    const freed = race.find((r) => r.status === 201)?.body.hold_token;
    await api(route.DELETE, "x", { method: "DELETE", json: { hold_token: freed }, params: { org: org.slug, slug: ev.slug }, expect: 200 });
    expect((await hold(ip)).status).toBe(201);
    expect((await hold(ip)).status).toBe(429);
    // Addresses are stored hashed; one IPv6 network is one client.
    expect(JSON.stringify(await sql(`SELECT client_key FROM ticket_holds WHERE event_id = $1`, [ev.id]))).not.toContain(ip);
    expect(holdClientKey("o", "e", "2001:db8::1")).toBe(holdClientKey("o", "e", "2001:0db8:0:0:ffff::2"));
    expect(holdClientKey("o", "e", "2001:db8::1")).not.toBe(holdClientKey("o", "e", "2001:db8:1::1"));
  });

  /* ---------------- shop-floor pay ---------------- */

  it("logging an operation for someone else never reveals their rate", async () => {
    const RATE = 4321;
    const staffId = randomUUID();
    const mine = randomUUID();
    const membership = randomUUID();
    const member = `itest-${randomUUID()}`;
    await sql(`INSERT INTO memberships (id, org_id, user_id, role, status, accepted_at) VALUES ($1, $2, $3, 'member', 'active', NOW())`, [membership, org.orgId, member]);
    const ins = (id: string, name: string, rate: number, m: string | null) => sql(`INSERT INTO staff_profiles (id, user_id, membership_id, display_name, employment_type, hourly_rate_minor, currency, weekly_hours, skills, active) VALUES ($1, $2, $3, $4, 'full_time', $5, 'USD', 40, '[]', TRUE)`, [id, org.dataId, m, name, rate]);
    await ins(staffId, "Well Paid", RATE, null);
    await ins(mine, "Me", 2000, membership);
    const products = await import("@/app/api/products/route");
    const product = async (name: string, stock: number) => (await api<{ product: { id: string } }>(products.POST, "x", { json: { name, sku: `${name}-${randomUUID().slice(0, 5)}`, track_stock: true, stock_on_hand: stock, cost_minor: 5, unit_price_minor: 100 }, expect: 201 })).body.product.id;
    const [fg, raw] = [await product("FG", 0), await product("RAW", 100)];
    const boms = await import("@/app/api/manufacturing/boms/route");
    const bom = (await api<{ bom: { id: string } }>(boms.POST, "x", { json: { product_id: fg, lines: [{ component_product_id: raw, qty: 1 }], operations: [{ seq: 10, name: "Assemble", setup_min: 0, run_min_per_unit: 1, labour_rate_minor: 0 }] }, expect: 201 })).body.bom;
    const bomAct = await import("@/app/api/manufacturing/boms/[id]/[action]/route");
    await api(bomAct.POST, "x", { method: "POST", params: { id: bom.id, action: "activate" }, expect: 200 });
    const orders = await import("@/app/api/manufacturing/orders/route");
    const order = (await api<{ production_order: { id: string } }>(orders.POST, "x", { json: { product_id: fg, qty_planned: 5 }, expect: 201 })).body.production_order;
    const act = await import("@/app/api/manufacturing/orders/[id]/[action]/route");
    const post = (action: string, json: Record<string, unknown>, expectStatus: number) => api<Record<string, unknown>>(act.POST, "x", { json, params: { id: order.id, action }, expect: expectStatus });
    await post("release", {}, 200);

    setScope(org, { role: "member", userId: member, email: "member@example.test" });
    const bodies: unknown[] = [];
    bodies.push((await post("operation", { seq: 10, minutes: 60, qty_good: 1, staff_id: staffId }, 201)).body);
    bodies.push((await post("start", { seq: 10, staff_id: staffId }, 201)).body);
    const one = await import("@/app/api/manufacturing/orders/[id]/route");
    bodies.push((await api(one.GET, "x", { params: { id: order.id }, expect: 200 })).body);
    bodies.push((await api(orders.GET, "x", { expect: 200 })).body);
    bodies.push((await api(act.GET, "x", { params: { id: order.id, action: "variance" }, expect: 200 })).body);
    const floor = await import("@/app/api/manufacturing/floor/route");
    bodies.push((await api(floor.GET, "x", { query: { all: "1" }, expect: 200 })).body);
    const time = await import("@/app/api/time/route");
    bodies.push((await api(time.GET, "x", { query: { ref: `production_order:${order.id}` }, expect: 200 })).body);
    for (const b of bodies) expect(JSON.stringify(b)).not.toMatch(new RegExp(`\\b${RATE}\\b`));
    // Your own rate stays visible to you.
    const own = (await post("operation", { seq: 10, minutes: 1, qty_good: 0, staff_id: mine }, 201)).body as { production_order: { operation_logs: Array<{ staff_id: string; rate_minor: number | null }>; labour_cost_minor: number | null } };
    expect(own.production_order.operation_logs.find((l) => l.staff_id === mine)?.rate_minor).toBe(2000);
    expect(own.production_order.labour_cost_minor).toBeNull();
    // A staff id from nowhere is refused instead of being stored.
    await post("operation", { seq: 10, minutes: 1, qty_good: 0, staff_id: "someone-elses-org" }, 404);

    setScope(org);
    const full = (await api<{ production_order: { labour_cost_minor: number; operation_logs: Array<{ staff_id: string; rate_minor: number }> } }>(one.GET, "x", { params: { id: order.id }, expect: 200 })).body.production_order;
    expect(full.operation_logs.find((l) => l.staff_id === staffId)?.rate_minor).toBe(RATE);
    expect(full.labour_cost_minor).toBeGreaterThanOrEqual(RATE);
  });

  /* ---------------- learning ---------------- */

  it("nobody grades their own work, as staff or as a customer; certificate email follows the learner's language", async () => {
    const courses = await import("@/app/api/learning/courses/route");
    const course = (await api<{ course: { id: string } }>(courses.POST, "x", { json: { title: `Safety ${randomUUID().slice(0, 4)}`, summary: "s", visibility: "public" }, expect: 201 })).body.course;
    const builder = await import("@/app/api/learning/courses/[id]/builder/route");
    const b = async (json: Record<string, unknown>) => (await api<{ id?: string }>(builder.POST, "x", { json, params: { id: course.id }, expect: 200 })).body.id as string;
    const section = await b({ op: "add_section", title: "One" });
    const lesson = await b({ op: "add_lesson", section_id: section, title: "Write it up", kind: "assignment" });
    await b({ op: "update_lesson", lesson_id: lesson, patch: { body_md: "Do it." } });
    const one = await import("@/app/api/learning/courses/[id]/route");
    await api(one.PATCH, "x", { method: "PATCH", json: { status: "published" }, params: { id: course.id }, expect: 200 });

    const learnerUser = `itest-${randomUUID()}`;
    const membership = randomUUID();
    const staffId = randomUUID();
    await sql(`INSERT INTO memberships (id, org_id, user_id, role, status, accepted_at) VALUES ($1, $2, $3, 'member', 'active', NOW())`, [membership, org.orgId, learnerUser]);
    await sql(`INSERT INTO staff_profiles (id, user_id, membership_id, display_name, email, employment_type, hourly_rate_minor, currency, weekly_hours, skills, active) VALUES ($1, $2, $3, 'Lara', 'lara@example.test', 'full_time', 0, 'USD', 40, '[]', TRUE)`, [staffId, org.dataId, membership]);
    const contactId = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, tags, lifecycle, language) VALUES ($1, $2, 'general', 'Luc', 'luc@example.test', '[]', 'customer', 'fr')`, [contactId, org.dataId]);
    const { enroll } = await import("@/lib/learning/enrollments");
    const { submitAssignment } = await import("@/lib/learning/learner");
    const asStaff = (await enroll(org.dataId, { courseId: course.id, staffId, source: "manual", notify: false })).enrollment;
    const asContact = (await enroll(org.dataId, { courseId: course.id, contactId, source: "manual", notify: false })).enrollment;
    const s1 = randomUUID();
    const s2 = randomUUID();
    await submitAssignment({ dataId: org.dataId, staffId }, asStaff.id, lesson, { id: s1, body_md: "mine", attachmentId: null });
    await submitAssignment({ dataId: org.dataId, contactId }, asContact.id, lesson, { id: s2, body_md: "mine", attachmentId: null });
    const grade = await import("@/app/api/learning/grading/[id]/route");
    const mark = (id: string, expectStatus: number) => api<{ error?: string }>(grade.POST, "x", { json: { status: "passed", grade_pct: 100 }, params: { id }, expect: expectStatus });

    setScope(org, { role: "member", userId: learnerUser, email: "lara@example.test" });
    expect((await mark(s1, 403)).body.error).toBe("own_submission");
    // Same person through a different sign-in with the same address, and a customer record with their address.
    setScope(org, { role: "owner", userId: "someone-else", email: "LARA@example.test" });
    await mark(s1, 403);
    setScope(org, { role: "member", userId: learnerUser, email: "Luc@example.test" });
    await mark(s2, 403);
    expect(await sql(`SELECT id FROM assignment_submissions WHERE id = ANY($1) AND status <> 'submitted'`, [[s1, s2]])).toHaveLength(0);
    setScope(org, { role: "manager", userId: "colleague", email: "colleague@example.test" });
    await mark(s1, 200);
    await mark(s2, 200);
    setScope(org);
    expect((await mail(org.dataId, "luc@example.test", "learning.completed")).subject).toMatch(/^Félicitations/);
    expect((await mail(org.dataId, "lara@example.test", "learning.completed")).subject).toMatch(/^Congratulations — you completed/);
  });
});
