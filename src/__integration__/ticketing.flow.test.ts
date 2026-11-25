/**
 * Events & ticketing end-to-end: create event + ticket types (early-bird ladder,
 * hidden comp) → publish → public detail with tier switching → hold race for
 * the last seat (one wins) → oversell race (N buyers, K seats) → checkout →
 * simulated payment → tickets issued with signed QR → door link → check-in →
 * duplicate scan rejected / forged QR rejected → transfer → cancel event
 * refunds the remaining paid orders → hold expiry sweep → 401/403.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, expectEvent, setScope, sql, sqlOne, waitForRows, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

interface Ev { id: string; slug: string; status: string; seats_taken: number }
interface TT { id: string; name: string; remaining: number | null }
interface PubType { id: string; name: string; state: string; purchasable: boolean }
interface HoldRes { hold_token: string; seats: number; subtotal_minor: number }
interface CheckoutRes { order: { number: string; status: string; total_minor: number }; pay_url: string | null; tickets_url: string }

const iso = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const tokenOf = (url: string) => url.split("/").pop() as string;

describeDb("events & ticketing flow", () => {
  let org: TestOrg;
  let ev: Ev;
  let early: TT;
  let regular: TT;
  let comp: TT;
  let holdA: HoldRes;
  let holdWinner: HoldRes;
  let checkoutA: CheckoutRes;
  let checkoutB: CheckoutRes;
  let doorToken: string;
  let codeA: string;

  beforeAll(async () => {
    org = await createTestOrg("ticketing");
    setScope(org);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  const pub = (path = "") => `/api/ticketing/public/${org.slug}/${ev.slug}${path}`;
  const pubParams = () => ({ org: org.slug, slug: ev.slug });

  it("staff creates an event with an early-bird ladder and a hidden comp ticket, then publishes", async () => {
    const events = await import("@/app/api/ticketing/events/route");
    const created = await api<{ event: Ev }>(events.POST, "/api/ticketing/events", {
      json: { title: "Launch Night", kind: "concert", starts_at: iso(48), ends_at: iso(51), timezone: "Europe/London", capacity: 2, currency: "USD", venue_name: "Hall A", refund_policy: "Full refund until 24h before.", questions: [{ id: "diet", label: "Diet", type: "select", required: true, options: ["veg", "any"] }] },
      expect: 201,
    });
    ev = created.body.event;
    expect(ev.slug).toBe("launch-night");
    expect(ev.status).toBe("draft");
    await api(events.POST, "/api/ticketing/events", { json: { title: "x", starts_at: iso(2), ends_at: iso(1) }, expect: 400 });

    const types = await import("@/app/api/ticketing/events/[id]/ticket-types/route");
    const status = await import("@/app/api/ticketing/events/[id]/status/route");
    // Publishing without ticket types is refused.
    await api(status.POST, `/api/ticketing/events/${ev.id}/status`, { json: { action: "publish" }, params: { id: ev.id }, expect: 409 });
    early = (await api<{ ticket_type: TT }>(types.POST, "x", { json: { name: "Early bird", price_minor: 1000, quantity: 1, tier_group: "ga", tier_rank: 0, max_per_order: 2 }, params: { id: ev.id }, expect: 201 })).body.ticket_type;
    regular = (await api<{ ticket_type: TT }>(types.POST, "x", { json: { name: "Regular", price_minor: 2000, quantity: 10, tier_group: "ga", tier_rank: 1, max_per_order: 1 }, params: { id: ev.id }, expect: 201 })).body.ticket_type;
    comp = (await api<{ ticket_type: TT }>(types.POST, "x", { json: { name: "Comp", price_minor: 0, quantity: 5, hidden: true, access_code: "VIP2026" }, params: { id: ev.id }, expect: 201 })).body.ticket_type;

    // Drafts are invisible publicly.
    const detail = await import("@/app/api/ticketing/public/[org]/[slug]/route");
    await api(detail.GET, pub(), { params: pubParams(), expect: 404 });

    const r = await api<{ event: Ev }>(status.POST, `/api/ticketing/events/${ev.id}/status`, { json: { action: "publish" }, params: { id: ev.id }, expect: 200 });
    expect(r.body.event.status).toBe("published");
    await expectEvent(org.dataId, "event.published", ev.id);
  });

  it("public page shows the current early-bird tier only; the comp ticket needs its code", async () => {
    const detail = await import("@/app/api/ticketing/public/[org]/[slug]/route");
    const r = await api<{ event: { ticket_types: PubType[]; has_hidden_types: boolean; on_sale: boolean } }>(detail.GET, pub(), { params: pubParams(), expect: 200 });
    const byName = Object.fromEntries(r.body.event.ticket_types.map((t) => [t.name, t]));
    expect(byName["Early bird"].state).toBe("on_sale");
    expect(byName["Regular"].state).toBe("upcoming_tier");
    expect(byName["Comp"]).toBeUndefined();
    expect(r.body.event.has_hidden_types).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain("online_url");
    const unlocked = await api<{ code_accepted: boolean; event: { ticket_types: PubType[] } }>(detail.GET, pub(), { params: pubParams(), query: { code: "vip2026" }, expect: 200 });
    expect(unlocked.body.code_accepted).toBe(true);
    expect(unlocked.body.event.ticket_types.some((t) => t.name === "Comp")).toBe(true);

    const list = await import("@/app/api/ticketing/public/[org]/route");
    const l = await api<{ events: Array<{ slug: string }> }>(list.GET, `/api/ticketing/public/${org.slug}`, { params: { org: org.slug }, expect: 200 });
    expect(l.body.events.map((e) => e.slug)).toContain(ev.slug);
  });

  it("max per order, hidden types and tier rules are enforced on hold", async () => {
    const hold = await import("@/app/api/ticketing/public/[org]/[slug]/hold/route");
    await api(hold.POST, pub("/hold"), { json: { lines: [{ ticket_type_id: regular.id, qty: 1 }] }, params: pubParams(), expect: 400 }); // upcoming tier
    await api(hold.POST, pub("/hold"), { json: { lines: [{ ticket_type_id: early.id, qty: 3 }] }, params: pubParams(), expect: 400 }); // max 2
    await api(hold.POST, pub("/hold"), { json: { lines: [{ ticket_type_id: comp.id, qty: 1 }] }, params: pubParams(), expect: 400 }); // no code
  });

  it("buyer A holds the early-bird seat; the ladder switches to Regular", async () => {
    const hold = await import("@/app/api/ticketing/public/[org]/[slug]/hold/route");
    holdA = (await api<HoldRes>(hold.POST, pub("/hold"), { json: { lines: [{ ticket_type_id: early.id, qty: 1 }] }, params: pubParams(), expect: 201 })).body;
    expect(holdA.seats).toBe(1);
    const t = await sqlOne<{ remaining: number }>(`SELECT remaining FROM ticket_types WHERE id = $1`, [early.id]);
    expect(Number(t?.remaining)).toBe(0);
    const detail = await import("@/app/api/ticketing/public/[org]/[slug]/route");
    const r = await api<{ event: { ticket_types: PubType[] } }>(detail.GET, pub(), { params: pubParams(), expect: 200 });
    const byName = Object.fromEntries(r.body.event.ticket_types.map((x) => [x.name, x]));
    expect(byName["Early bird"].state).toBe("sold_out");
    expect(byName["Regular"].state).toBe("on_sale");
  });

  it("two concurrent buyers race for the last seat: exactly one wins", async () => {
    const hold = await import("@/app/api/ticketing/public/[org]/[slug]/hold/route");
    const [b, c] = await Promise.all([
      api<HoldRes & { error?: string }>(hold.POST, pub("/hold"), { json: { lines: [{ ticket_type_id: regular.id, qty: 1 }] }, params: pubParams() }),
      api<HoldRes & { error?: string }>(hold.POST, pub("/hold"), { json: { lines: [{ ticket_type_id: regular.id, qty: 1 }] }, params: pubParams() }),
    ]);
    const statuses = [b.status, c.status].sort();
    expect(statuses).toEqual([201, 409]);
    holdWinner = (b.status === 201 ? b : c).body;
    const loser = (b.status === 201 ? c : b).body;
    expect(loser.error).toBe("sold_out");
    const e = await sqlOne<{ seats_taken: number }>(`SELECT seats_taken FROM ticketed_events WHERE id = $1`, [ev.id]);
    expect(Number(e?.seats_taken)).toBe(2);
  });

  it("checkout turns holds into 'events' orders with invoices; required answers are checked", async () => {
    const checkout = await import("@/app/api/ticketing/public/[org]/[slug]/checkout/route");
    await api(checkout.POST, pub("/checkout"), { json: { hold_token: holdA.hold_token, name: "Ann Buyer", email: "ann@example.test" }, params: pubParams(), expect: 400 });
    checkoutA = (await api<CheckoutRes>(checkout.POST, pub("/checkout"), {
      json: { hold_token: holdA.hold_token, name: "Ann Buyer", email: "ann@example.test", attendees: { [early.id]: [{ name: "Ann Buyer", email: "ann@example.test", answers: { diet: "veg" } }] }, consent: { marketing: true } },
      params: pubParams(),
      expect: 201,
    })).body;
    expect(checkoutA.order.status).toBe("pending_payment");
    expect(checkoutA.order.total_minor).toBe(1000);
    expect(checkoutA.pay_url).toContain("/p/pay/");
    // Same hold twice → 409.
    await api(checkout.POST, pub("/checkout"), { json: { hold_token: holdA.hold_token, name: "Ann", email: "ann@example.test", attendees: { [early.id]: [{ name: "A", email: "ann@example.test", answers: { diet: "veg" } }] } }, params: pubParams(), expect: 409 });
    const o = await sqlOne<{ channel: string; invoice_id: string }>(`SELECT channel, invoice_id FROM orders WHERE user_id = $1 AND number = $2`, [org.dataId, checkoutA.order.number]);
    expect(o?.channel).toBe("events");
    expect(o?.invoice_id).toBeTruthy();
    const lines = await sql(`SELECT id FROM ticket_order_lines WHERE user_id = $1 AND event_id = $2`, [org.dataId, ev.id]);
    expect(lines).toHaveLength(1);

    checkoutB = (await api<CheckoutRes>(checkout.POST, pub("/checkout"), {
      json: { hold_token: holdWinner.hold_token, name: "Bea Buyer", email: "bea@example.test", attendees: { [regular.id]: [{ name: "Bea Buyer", email: "bea@example.test", answers: { diet: "any" } }] } },
      params: pubParams(),
      expect: 201,
    })).body;
    expect(checkoutB.order.total_minor).toBe(2000);
  });

  it("buyer link shows 'awaiting payment' before the payment lands", async () => {
    const t = await import("@/app/api/ticketing/t/[token]/route");
    const tok = tokenOf(checkoutA.tickets_url);
    const r = await api<{ order_status: string; tickets: unknown[] }>(t.GET, `/api/ticketing/t/${tok}`, { params: { token: tok }, expect: 200 });
    expect(r.body.order_status).toBe("pending_payment");
    expect(r.body.tickets).toHaveLength(0);
  });

  it("simulated payment issues tickets with signed QR codes and emails them (no shop email)", async () => {
    const pay = await import("@/app/api/p/pay/[token]/route");
    for (const c of [checkoutA, checkoutB]) {
      const payToken = (c.pay_url as string).split("/p/pay/")[1].split("?")[0];
      const r = await api<{ status: string }>(pay.POST, `/api/p/pay/${payToken}`, { json: { outcome: "success" }, params: { token: payToken }, expect: 200 });
      expect(r.body.status).toBe("paid");
    }
    const tickets = await waitForRows<{ id: string; code: string; status: string; holder_email: string; answers: string }>(`SELECT id, code, status, holder_email, answers FROM event_tickets WHERE user_id = $1 AND event_id = $2 ORDER BY holder_email`, [org.dataId, ev.id], 2);
    expect(tickets.map((t) => t.status)).toEqual(["valid", "valid"]);
    expect(JSON.parse(tickets[0].answers)).toEqual({ diet: "veg" });
    codeA = tickets[0].code;
    expect(codeA).toMatch(/^[0-9A-Z]{10}$/);
    const o = await sqlOne<{ status: string }>(`SELECT status FROM orders WHERE user_id = $1 AND number = $2`, [org.dataId, checkoutA.order.number]);
    expect(o?.status).toBe("paid");
    const hold = await sqlOne<{ status: string }>(`SELECT status FROM ticket_holds WHERE user_id = $1 AND order_id = (SELECT id FROM orders WHERE user_id = $1 AND number = $2)`, [org.dataId, checkoutA.order.number]);
    expect(hold?.status).toBe("converted");
    await expectEvent(org.dataId, "ticket.sold", tickets[0].id);
    const mail = await waitForRows<{ subject: string; body: string }>(`SELECT subject, body FROM notification_outbox WHERE user_id = $1 AND recipient = $2 AND data LIKE '%event_tickets%'`, [org.dataId, "ann@example.test"]);
    expect(mail[0].subject).toContain("Launch Night");
    expect(mail[0].body).toContain("/tickets/");
    const shop = await sql(`SELECT id FROM notification_outbox WHERE user_id = $1 AND data LIKE '%order_confirmation%'`, [org.dataId]);
    expect(shop).toHaveLength(0);

    const t = await import("@/app/api/ticketing/t/[token]/route");
    const tok = tokenOf(checkoutA.tickets_url);
    const view = await api<{ tickets: Array<{ code: string; qr_svg: string | null; transferable: boolean }> }>(t.GET, `/api/ticketing/t/${tok}`, { params: { token: tok }, expect: 200 });
    expect(view.body.tickets).toHaveLength(1);
    expect(view.body.tickets[0].qr_svg).toContain("<svg");
    expect(view.body.tickets[0].transferable).toBe(true);
    const pdf = await import("@/app/api/ticketing/t/[token]/pdf/route");
    const p = await api<string>(pdf.GET, `/api/ticketing/t/${tok}/pdf`, { params: { token: tok }, expect: 200 });
    expect(p.res.headers.get("content-type")).toBe("application/pdf");
    const ics = await import("@/app/api/ticketing/t/[token]/ics/route");
    const i = await api<string>(ics.GET, `/api/ticketing/t/${tok}/ics`, { params: { token: tok }, expect: 200 });
    expect(String(i.body)).toContain("BEGIN:VEVENT");
  });

  it("door staff check in by QR; a duplicate scan is rejected; forged codes are invalid", async () => {
    const links = await import("@/app/api/ticketing/events/[id]/checkin-links/route");
    const l = await api<{ url: string }>(links.POST, "x", { json: { label: "Front door", gate: "A" }, params: { id: ev.id }, expect: 201 });
    doorToken = tokenOf(l.body.url);
    const door = await import("@/app/api/ticketing/checkin/[token]/route");
    const { signTicketPayload } = await import("@/lib/ticketing/qr-sign");
    const payload = signTicketPayload(codeA);

    const first = await api<{ result: string; ticket: { holder_name: string }; counts: { checked_in: number; total: number } }>(door.POST, `/api/ticketing/checkin/${doorToken}`, { json: { code: payload, client_scan_id: "scan-1" }, params: { token: doorToken }, expect: 200 });
    expect(first.body.result).toBe("ok");
    expect(first.body.ticket.holder_name).toBe("Ann Buyer");
    expect(first.body.counts).toMatchObject({ checked_in: 1, total: 2 });
    expect(JSON.stringify(first.body)).not.toContain("ann@example.test"); // door staff never see emails
    const t = await sqlOne<{ status: string; checked_in_gate: string }>(`SELECT status, checked_in_gate FROM event_tickets WHERE code = $1`, [codeA]);
    expect(t).toMatchObject({ status: "checked_in", checked_in_gate: "A" });
    await expectEvent(org.dataId, "ticket.checked_in");

    const dup = await api<{ result: string; message: string }>(door.POST, `/api/ticketing/checkin/${doorToken}`, { json: { code: payload, client_scan_id: "scan-2" }, params: { token: doorToken }, expect: 200 });
    expect(dup.body.result).toBe("duplicate");
    expect(dup.body.message).toMatch(/Already checked in/);
    // Offline replay of scan-1 reports the stored outcome, it is not a new scan.
    const replay = await api<{ result: string; replay: boolean }>(door.POST, `/api/ticketing/checkin/${doorToken}`, { json: { scans: [{ code: payload, client_scan_id: "scan-1" }] }, params: { token: doorToken }, expect: 200 });
    expect(replay.body).toMatchObject({ results: [{ result: "ok", replay: true }] });
    const forged = await api<{ result: string }>(door.POST, `/api/ticketing/checkin/${doorToken}`, { json: { code: `KHT1.${codeA}.AAAAAAAAAAAAAAAA` }, params: { token: doorToken }, expect: 200 });
    expect(forged.body.result).toBe("invalid");
    const search = await api<{ results: Array<{ holder_name: string }> }>(door.GET, `/api/ticketing/checkin/${doorToken}`, { params: { token: doorToken }, query: { q: "bea" }, expect: 200 });
    expect(search.body.results.map((r) => r.holder_name)).toEqual(["Bea Buyer"]);
  });

  it("a holder transfers their ticket: old code stops working, the new holder is emailed", async () => {
    const t = await import("@/app/api/ticketing/t/[token]/route");
    const tok = tokenOf(checkoutB.tickets_url);
    const before = await sqlOne<{ id: string; code: string }>(`SELECT id, code FROM event_tickets WHERE user_id = $1 AND holder_email = 'bea@example.test' AND status = 'valid'`, [org.dataId]);
    await api(t.POST, `/api/ticketing/t/${tok}`, { json: { ticket_id: before?.id, name: "Cal Friend", email: "cal@example.test" }, params: { token: tok }, expect: 200 });
    const old = await sqlOne<{ status: string }>(`SELECT status FROM event_tickets WHERE id = $1`, [before?.id]);
    expect(old?.status).toBe("transferred");
    const fresh = await sqlOne<{ code: string; status: string; transfer_count: number }>(`SELECT code, status, transfer_count FROM event_tickets WHERE user_id = $1 AND holder_email = 'cal@example.test'`, [org.dataId]);
    expect(fresh).toMatchObject({ status: "valid", transfer_count: 1 });
    expect(fresh?.code).not.toBe(before?.code);
    await waitForRows(`SELECT id FROM notification_outbox WHERE user_id = $1 AND recipient = 'cal@example.test' AND data LIKE '%event_ticket_transfer%'`, [org.dataId]);
    const door = await import("@/app/api/ticketing/checkin/[token]/route");
    const { signTicketPayload } = await import("@/lib/ticketing/qr-sign");
    const stale = await api<{ result: string }>(door.POST, `/api/ticketing/checkin/${doorToken}`, { json: { code: signTicketPayload(before?.code as string) }, params: { token: doorToken }, expect: 200 });
    expect(stale.body.result).toBe("invalid");
  });

  it("staff see sales, attendees (CSV export) and enforce roles", async () => {
    const one = await import("@/app/api/ticketing/events/[id]/route");
    const d = await api<{ sales: { sold: number; checked_in: number; revenue_minor: number; series: unknown[] } }>(one.GET, "x", { params: { id: ev.id }, expect: 200 });
    expect(d.body.sales).toMatchObject({ sold: 2, checked_in: 1, revenue_minor: 3000 });
    expect(d.body.sales.series).toHaveLength(30);
    const att = await import("@/app/api/ticketing/events/[id]/attendees/route");
    const csv = await api<string>(att.GET, "x", { params: { id: ev.id }, query: { format: "csv" }, expect: 200 });
    expect(String(csv.body).split("\n")[0]).toContain("holder_email");
    expect(String(csv.body)).toContain("cal@example.test");
    setScope(org, { role: "viewer" });
    await api(one.PATCH, "x", { method: "PATCH", json: { title: "Nope" }, params: { id: ev.id }, expect: 403 });
    setScope(null);
    await api(one.GET, "x", { params: { id: ev.id }, expect: 401 });
    setScope(org);
  });

  it("cancelling the event refunds every paid order and voids the door", async () => {
    const status = await import("@/app/api/ticketing/events/[id]/status/route");
    const r = await api<{ event: Ev; orders: number; refunded_minor: number; failures: unknown[] }>(status.POST, "x", { json: { action: "cancel", reason: "Venue flooded" }, params: { id: ev.id }, expect: 200 });
    expect(r.body.event.status).toBe("cancelled");
    expect(r.body.failures).toEqual([]);
    expect(r.body.orders).toBe(2);
    expect(r.body.refunded_minor).toBe(3000);
    const orders = await sql<{ status: string }>(`SELECT status FROM orders WHERE user_id = $1 AND channel = 'events'`, [org.dataId]);
    expect(orders.map((o) => o.status)).toEqual(["refunded", "refunded"]);
    const refunds = await sqlOne<{ r: string }>(`SELECT SUM(refunded_minor) AS r FROM invoice_payments WHERE invoice_id IN (SELECT invoice_id FROM orders WHERE user_id = $1 AND channel = 'events')`, [org.dataId]);
    expect(Number(refunds?.r)).toBe(3000);
    const live = await sql(`SELECT id FROM event_tickets WHERE user_id = $1 AND event_id = $2 AND status IN ('valid', 'checked_in')`, [org.dataId, ev.id]);
    expect(live).toHaveLength(0);
    await expectEvent(org.dataId, "event.cancelled", ev.id);
    await waitForRows(`SELECT id FROM notification_outbox WHERE user_id = $1 AND recipient = 'ann@example.test' AND subject LIKE 'Cancelled:%'`, [org.dataId]);
    const door = await import("@/app/api/ticketing/checkin/[token]/route");
    const { signTicketPayload } = await import("@/lib/ticketing/qr-sign");
    const cal = await sqlOne<{ code: string }>(`SELECT code FROM event_tickets WHERE user_id = $1 AND holder_email = 'cal@example.test'`, [org.dataId]);
    const s = await api<{ result: string }>(door.POST, "x", { json: { code: signTicketPayload(cal?.code as string) }, params: { token: doorToken }, expect: 200 });
    expect(s.body.result).toBe("refunded");
    // Re-running cancel is safe and refunds nothing more.
    const again = await api<{ refunded_minor: number }>(status.POST, "x", { json: { action: "cancel" }, params: { id: ev.id }, expect: 200 });
    expect(again.body.refunded_minor).toBe(0);
  });

  it("oversell race: 12 concurrent buyers for 5 seats → exactly 5 holds; expired holds release seats", async () => {
    const events = await import("@/app/api/ticketing/events/route");
    const types = await import("@/app/api/ticketing/events/[id]/ticket-types/route");
    const status = await import("@/app/api/ticketing/events/[id]/status/route");
    const e2 = (await api<{ event: Ev }>(events.POST, "x", { json: { title: "Race Meetup", starts_at: iso(24), ends_at: iso(26), capacity: 5 }, expect: 201 })).body.event;
    const t2 = (await api<{ ticket_type: TT }>(types.POST, "x", { json: { name: "Free", price_minor: 0, quantity: 100 }, params: { id: e2.id }, expect: 201 })).body.ticket_type;
    await api(status.POST, "x", { json: { action: "publish" }, params: { id: e2.id }, expect: 200 });
    const hold = await import("@/app/api/ticketing/public/[org]/[slug]/hold/route");
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => api(hold.POST, "x", { json: { lines: [{ ticket_type_id: t2.id, qty: 1 }] }, params: { org: org.slug, slug: e2.slug }, headers: { "x-forwarded-for": `10.0.0.${i + 1}` } }))
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(5);
    expect(results.filter((r) => r.status === 409)).toHaveLength(7);
    const after = await sqlOne<{ seats_taken: number }>(`SELECT seats_taken FROM ticketed_events WHERE id = $1`, [e2.id]);
    expect(Number(after?.seats_taken)).toBe(5);
    const tt = await sqlOne<{ remaining: number }>(`SELECT remaining FROM ticket_types WHERE id = $1`, [t2.id]);
    expect(Number(tt?.remaining)).toBe(95);

    const { runTicketingSweep } = await import("@/lib/ticketing/cron");
    const swept = await runTicketingSweep(new Date(Date.now() + 3_600_000));
    expect(swept.holds_expired).toBeGreaterThanOrEqual(5);
    const released = await sqlOne<{ seats_taken: number }>(`SELECT seats_taken FROM ticketed_events WHERE id = $1`, [e2.id]);
    expect(Number(released?.seats_taken)).toBe(0);
    const tt2 = await sqlOne<{ remaining: number }>(`SELECT remaining FROM ticket_types WHERE id = $1`, [t2.id]);
    expect(Number(tt2?.remaining)).toBe(100);
  });
});
