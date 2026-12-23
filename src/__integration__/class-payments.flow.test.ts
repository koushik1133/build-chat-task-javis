/**
 * Paying for a class online, with the simulated provider: the place is held and confirmed by the payment (part or
 * whole), an abandoned one is given back, a payment that arrives late takes the place again or goes back, and
 * cancelling follows the class's own rule. The public form answers the same for every address.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

interface Booked {
  seat: { status: string };
  payment?: { url: string; amount_minor: number; currency: string };
}

describeDb("paying for classes online", () => {
  let org: TestOrg;
  let typeId = "";
  let slug = "";
  const D = () => org.dataId;

  async function session(h: number, capacity = 5): Promise<string> {
    const { createSession } = await import("@/lib/scheduling/classes");
    return (await createSession(D(), { booking_type_id: typeId, starts_at: hours(h), capacity, force: true })).id;
  }
  async function rule(body: Record<string, unknown>) {
    const rules = await import("@/app/api/payment-plans/rules/route");
    await api(rules.PUT, "/api/payment-plans/rules", { method: "PUT", json: { target_kind: "booking_type", target_id: typeId, refundable: true, cutoff_hours: 24, hold_minutes: 60, card_on_file: false, ...body }, expect: 200 });
  }
  async function book(sessionId: string, email: string, extra: Record<string, unknown> = {}) {
    const route = await import("@/app/api/book/[org]/classes/route");
    return api<Booked>(route.POST, `/api/book/${slug}/classes`, { json: { session_id: sessionId, name: email.split("@")[0], email, ...extra }, params: { org: slug } });
  }
  async function pay(url: string) {
    const token = url.split("/p/pay/")[1].split("?")[0];
    const route = await import("@/app/api/p/pay/[token]/route");
    return api<{ ok?: boolean; error?: string }>(route.POST, `/api/p/pay/${token}`, { json: { outcome: "success" }, params: { token } });
  }
  const seatOf = (sessionId: string, email: string) =>
    sqlOne<{ id: string; status: string; pay: string; invoice_id: string; due_minor: string }>(
      `SELECT b.id, b.status, p.status AS pay, p.invoice_id, p.due_minor FROM class_bookings b JOIN class_payments p ON p.id = b.id WHERE b.user_id = $1 AND b.session_id = $2 AND b.email = $3 ORDER BY b.created_at DESC LIMIT 1`,
      [D(), sessionId, email]
    );
  const taken = async (id: string) => Number((await sqlOne<{ n: number }>(`SELECT booked_count AS n FROM class_sessions WHERE id = $1`, [id]))?.n);
  const invoice = (id: string) => sqlOne<{ status: string; total_minor: string; paid_minor: string }>(`SELECT status, total_minor, paid_minor FROM invoices WHERE id = $1`, [id]);
  const mails = async (email: string) => (await sql<{ subject: string; body: string }>(`SELECT subject, body FROM notification_outbox WHERE user_id = $1 AND recipient = $2 ORDER BY created_at ASC`, [D(), email]));
  const lapse = async (seatId: string) => sql(`UPDATE class_payments SET hold_expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [seatId]);
  const release = async () => (await import("@/lib/scheduling/class-payments")).releaseUnpaidClassPlaces();

  beforeAll(async () => {
    org = await createTestOrg("classpay");
    setScope(org);
    const cal = await import("@/app/api/calendar/route");
    await api(cal.PATCH, "/api/calendar", { method: "PATCH", json: { timezone: "UTC", rules: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_minute: 0, end_minute: 1440 })) }, expect: 200 });
    const bt = await import("@/app/api/calendar/booking-types/route");
    typeId = (await api<{ type: { id: string } }>(bt.POST, "/api/calendar/booking-types", { json: { name: "Pottery", slug: "potterypay", duration_minutes: 60, min_notice_minutes: 0, max_days_ahead: 60, price_minor: 4000, currency: "USD" }, expect: 201 })).body.type.id;
    const { orgSlugFor } = await import("@/lib/memberships/plans");
    slug = (await orgSlugFor(D())) as string;
  });
  afterAll(async () => {
    if (org) await cleanupDataIds([org.dataId]);
  });

  it("without a payment rule the class books as before", async () => {
    const s = await session(100);
    const r = await book(s, "free@example.test");
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ seat: { status: "booked" } });
    expect(await sql(`SELECT id FROM class_payments WHERE user_id = $1`, [D()])).toHaveLength(0);
  });

  it("the full price: the place is held, the payment confirms it, and the customer is told", async () => {
    await rule({ deposit_mode: "percent", percent_bp: 10_000 });
    const s = await session(100);
    const r = await book(s, "ann@example.test");
    expect(r.status).toBe(201);
    expect(r.body.seat.status).toBe("awaiting_payment");
    expect(r.body.payment?.amount_minor).toBeGreaterThanOrEqual(4000);
    expect(await taken(s)).toBe(1);
    let seat = await seatOf(s, "ann@example.test");
    expect(seat).toMatchObject({ status: "booked", pay: "awaiting" });
    expect((await mails("ann@example.test")).map((m) => m.subject).join()).toMatch(/Pay to keep your place/);

    expect((await pay(r.body.payment!.url)).status).toBe(200);
    seat = await seatOf(s, "ann@example.test");
    expect(seat).toMatchObject({ status: "booked", pay: "paid" });
    expect((await invoice(seat!.invoice_id))?.status).toBe("paid");
    expect((await mails("ann@example.test")).some((m) => /confirmed/.test(m.body) && /\/book\/cancel\//.test(m.body))).toBe(true);
    // Paid: the sweep leaves it alone, however late it runs.
    await lapse(seat!.id);
    await release();
    expect(await seatOf(s, "ann@example.test")).toMatchObject({ status: "booked", pay: "paid" });
  });

  it("part of the price confirms the place and leaves the rest owed", async () => {
    await rule({ deposit_mode: "percent", percent_bp: 2500 });
    const s = await session(100);
    const r = await book(s, "bo@example.test");
    const seat = await seatOf(s, "bo@example.test");
    const total = Number((await invoice(seat!.invoice_id))!.total_minor);
    expect(r.body.payment?.amount_minor).toBe(Math.round(total / 4));
    await pay(r.body.payment!.url);
    expect(await seatOf(s, "bo@example.test")).toMatchObject({ status: "booked", pay: "paid" });
    expect(Number((await invoice(seat!.invoice_id))!.paid_minor)).toBe(Math.round(total / 4));
  });

  it("an abandoned payment gives the place back once, and a late one takes it again", async () => {
    await rule({ deposit_mode: "percent", percent_bp: 10_000 });
    const s = await session(100, 1);
    const r = await book(s, "cy@example.test");
    const seat = (await seatOf(s, "cy@example.test"))!;
    await lapse(seat.id);
    const [a, b] = await Promise.all([release(), release()]);
    expect(a.released + b.released).toBe(1);
    expect(await seatOf(s, "cy@example.test")).toMatchObject({ status: "cancelled", pay: "released" });
    expect(await taken(s)).toBe(0);
    expect((await invoice(seat.invoice_id))?.status).toBe("void");
    expect((await mails("cy@example.test")).some((m) => /not kept/.test(m.subject))).toBe(true);

    expect((await pay(r.body.payment!.url)).status).toBe(200);
    expect(await seatOf(s, "cy@example.test")).toMatchObject({ status: "booked", pay: "paid" });
    expect(await taken(s)).toBe(1);
  });

  it("a late payment for a class that filled up is sent back", async () => {
    const s = await session(100, 1);
    const first = await book(s, "di@example.test");
    const seat = (await seatOf(s, "di@example.test"))!;
    await lapse(seat.id);
    await release();
    const second = await book(s, "ed@example.test");
    await pay(second.body.payment!.url);
    expect((await pay(first.body.payment!.url)).status).toBe(200);
    expect(await seatOf(s, "di@example.test")).toMatchObject({ status: "cancelled", pay: "refunded" });
    expect(await taken(s)).toBe(1);
    expect(Number((await invoice(seat.invoice_id))!.paid_minor)).toBe(0);
    expect((await mails("di@example.test")).some((m) => /returning/.test(m.body) && /full/.test(m.body))).toBe(true);
  });

  it("cancelling in time returns the money; too late keeps it; an unpaid place just closes", async () => {
    const { cancelSeatByToken, cancelSeat } = await import("@/lib/scheduling/classes");
    const tokenFrom = async (email: string) => {
      const all = (await mails(email)).filter((m) => m.body.includes("/book/cancel/") && /confirmed/.test(m.body));
      return /\/book\/cancel\/([A-Za-z0-9_-]+)/.exec(all[all.length - 1].body)![1];
    };
    const early = await session(100);
    const r1 = await book(early, "fi@example.test");
    await pay(r1.body.payment!.url);
    const fi = (await seatOf(early, "fi@example.test"))!;
    const { classCancelPreview } = await import("@/lib/scheduling/class-payments");
    const token = await tokenFrom("fi@example.test");
    expect(await classCancelPreview(token)).toMatchObject({ refunded: true });
    const done = await cancelSeatByToken(token);
    expect(done?.money).toMatchObject({ refunded: true });
    expect(await seatOf(early, "fi@example.test")).toMatchObject({ status: "cancelled", pay: "refunded" });
    expect(Number((await invoice(fi.invoice_id))!.paid_minor)).toBe(0);

    // Two hours before the class is inside the 24 hour rule.
    const soon = await session(2);
    const r2 = await book(soon, "gu@example.test");
    await pay(r2.body.payment!.url);
    const gu = (await seatOf(soon, "gu@example.test"))!;
    const late = await cancelSeatByToken(await tokenFrom("gu@example.test"));
    expect(late?.money).toMatchObject({ refunded: false });
    expect(await seatOf(soon, "gu@example.test")).toMatchObject({ status: "cancelled", pay: "kept" });
    expect(Number((await invoice(gu.invoice_id))!.paid_minor)).toBeGreaterThan(0);

    const open = await session(100);
    await book(open, "hal@example.test");
    const hal = (await seatOf(open, "hal@example.test"))!;
    await cancelSeat(D(), hal.id, null);
    expect(await seatOf(open, "hal@example.test")).toMatchObject({ status: "cancelled", pay: "cancelled" });
    expect((await invoice(hal.invoice_id))?.status).toBe("void");
  });

  it("the business cancelling the class returns every payment, whatever the rule says", async () => {
    await rule({ deposit_mode: "percent", percent_bp: 10_000, refundable: false });
    const s = await session(3);
    const r = await book(s, "ivy@example.test");
    await pay(r.body.payment!.url);
    const { cancelSession } = await import("@/lib/scheduling/classes");
    await cancelSession(D(), s, "Teacher ill");
    const ivy = (await seatOf(s, "ivy@example.test"))!;
    expect(ivy).toMatchObject({ status: "cancelled", pay: "refunded" });
    expect(Number((await invoice(ivy.invoice_id))!.paid_minor)).toBe(0);
  });

  it("a repeat address is answered like a new one, and paying twice sends the second payment back", async () => {
    await rule({ deposit_mode: "percent", percent_bp: 10_000 });
    const s = await session(100);
    const one = await book(s, "jo@example.test");
    await pay(one.body.payment!.url);
    const two = await book(s, "jo@example.test");
    expect(two.status).toBe(one.status);
    expect(Object.keys(two.body).sort()).toEqual(Object.keys(one.body).sort());
    await pay(two.body.payment!.url);
    const rows = await sql<{ status: string; pay: string }>(`SELECT b.status, p.status AS pay FROM class_bookings b JOIN class_payments p ON p.id = b.id WHERE b.session_id = $1 AND b.email = 'jo@example.test' ORDER BY b.created_at`, [s]);
    expect(rows).toEqual([
      { status: "booked", pay: "paid" },
      { status: "cancelled", pay: "refunded" },
    ]);
    expect(await taken(s)).toBe(1);
  });

  it("staff bookings and prepaid sessions are never asked to pay online", async () => {
    const { bookSeat } = await import("@/lib/scheduling/classes");
    const s = await session(100);
    const staff = await bookSeat(D(), s, { name: "Kim", email: "kim@example.test", source: "manual" });
    expect(staff.payment).toBeUndefined();
    const { createPack } = await import("@/lib/scheduling/packs");
    await createPack(D(), { contact_id: staff.seat.contact_id as string, sessions: 2 });
    const s2 = await session(120);
    const own = await bookSeat(D(), s2, { name: "Kim", email: "kim@example.test", source: "public", provenEmail: "kim@example.test" });
    expect(own.packId).toBeTruthy();
    expect(own.payment).toBeUndefined();
  });
});
