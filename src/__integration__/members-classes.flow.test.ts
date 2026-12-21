/**
 * Members and classes against a real database: staff add a member, a cancelled seat after the class started keeps
 * its credit, a sold pack waits for payment, a membership unlocks a members-only class, a customer enrolled in a
 * repeating class is seated in every session (and in one added later) and unenrolling frees only the future seats.
 * The race over a half-finished hire refund lives in review14-correct.flow.test.ts.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

describeDb("members, classes and packs", () => {
  let org: TestOrg;
  let typeId = "";
  const D = () => org.dataId;

  async function contact(name: string, email: string): Promise<string> {
    const { upsertBookingContact } = await import("@/lib/calendar/booking");
    const c = await upsertBookingContact(D(), { name, email });
    return (c as { id: string }).id;
  }
  async function session(h: number, extra: Record<string, unknown> = {}) {
    const { createSession } = await import("@/lib/scheduling/classes");
    return createSession(D(), { booking_type_id: typeId, starts_at: hours(h), capacity: 5, ...extra } as Parameters<typeof createSession>[1]);
  }
  const left = async (packId: string) => Number((await sqlOne<{ remaining: number }>(`SELECT remaining FROM session_packs WHERE id = $1`, [packId]))?.remaining);

  beforeAll(async () => {
    org = await createTestOrg("members15");
    setScope(org);
    const cal = await import("@/app/api/calendar/route");
    await api(cal.PATCH, "/api/calendar", { method: "PATCH", json: { timezone: "UTC", rules: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_minute: 0, end_minute: 1440 })) }, expect: 200 });
    const bt = await import("@/app/api/calendar/booking-types/route");
    typeId = (await api<{ type: { id: string } }>(bt.POST, "/api/calendar/booking-types", { json: { name: "Yoga", slug: "yoga15", duration_minutes: 60, min_notice_minutes: 0, max_days_ahead: 60 }, expect: 201 })).body.type.id;
  });
  afterAll(async () => {
    if (org) await cleanupDataIds([org.dataId]);
  });

  it("staff add a member who paid in cash: the plan starts, the invoice is paid, the books have the payment", async () => {
    const { createPlan, PlanInputSchema } = await import("@/lib/memberships/plans");
    const plan = await createPlan(D(), PlanInputSchema.parse({ name: "Gold", amount_minor: 5000, currency: "USD", interval: "month", interval_count: 1, trial_days: 7 }));
    const { addMember } = await import("@/lib/memberships/subscriptions");
    const c = await contact("Mia Member", "mia@example.test");
    const out = await addMember(D(), { plan_id: plan.id, contact_id: c, quantity: 1, payment: "cash" });
    expect(out.status).toBe("active");
    const sub = await sqlOne<{ status: string; trial_ends_at: string | null }>(`SELECT status, trial_ends_at FROM customer_subscriptions WHERE id = $1`, [out.subscription_id]);
    expect(sub).toMatchObject({ status: "active", trial_ends_at: null });
    const inv = await sqlOne<{ status: string; paid_minor: string }>(`SELECT status, paid_minor FROM invoices WHERE id = $1`, [out.invoice_id]);
    expect(inv).toMatchObject({ status: "paid", paid_minor: "5000" });
    expect(await sql(`SELECT id FROM invoice_payments WHERE invoice_id = $1 AND provider = 'cash' AND status = 'succeeded'`, [out.invoice_id])).toHaveLength(1);
    // The same customer cannot be added to the same plan twice.
    await expect(addMember(D(), { plan_id: plan.id, contact_id: c, quantity: 1, payment: "cash" })).rejects.toMatchObject({ code: "already_member" });

    // Invoice now: active at once, the invoice waits to be paid.
    const d = await contact("Ian Invoice", "ian@example.test");
    const inv2 = await addMember(D(), { plan_id: plan.id, contact_id: d, quantity: 1, payment: "invoice" });
    expect(inv2.status).toBe("active");
    expect((await sqlOne<{ status: string }>(`SELECT status FROM invoices WHERE id = $1`, [inv2.invoice_id]))?.status).toBe("sent");
  });

  it("a seat cancelled after the class started keeps the credit; with a staff reason it goes back; the customer link is refused", async () => {
    const { bookSeat, cancelSeat, cancelSeatByToken } = await import("@/lib/scheduling/classes");
    const { createPack } = await import("@/lib/scheduling/packs");
    const c = await contact("Cara Credit", "cara@example.test");
    const pack = await createPack(D(), { contact_id: c, sessions: 3 });
    const s1 = await session(48);
    const s2 = await session(72);
    const s3 = await session(96);
    const a = await bookSeat(D(), s1.id, { name: "Cara", contactId: c, source: "manual" });
    const b = await bookSeat(D(), s2.id, { name: "Cara", contactId: c, source: "manual" });
    const k = await bookSeat(D(), s3.id, { name: "Cara", contactId: c, source: "manual" });
    expect(await left(pack.id)).toBe(0);
    // Class one starts an hour ago.
    await sql(`UPDATE class_sessions SET starts_at = NOW() - INTERVAL '1 hour', ends_at = NOW() WHERE id = $1`, [s1.id]);
    await sql(`UPDATE class_sessions SET starts_at = NOW() - INTERVAL '1 hour', ends_at = NOW() WHERE id = $1`, [s2.id]);
    await expect(cancelSeatByToken(a.cancelToken)).rejects.toMatchObject({ code: "class_started" });
    expect(await left(pack.id)).toBe(0);
    await cancelSeat(D(), a.seat.id, null);
    expect(await left(pack.id)).toBe(0);
    await cancelSeat(D(), b.seat.id, "Instructor was ill");
    expect(await left(pack.id)).toBe(1);
    // Attended seats cannot be cancelled by the link, even for a class that has not started.
    await sql(`UPDATE class_bookings SET status = 'attended' WHERE id = $1`, [k.seat.id]);
    await expect(cancelSeatByToken(k.cancelToken)).rejects.toMatchObject({ code: "seat_closed" });
    // Before the class, the link works and the credit goes back exactly once.
    const s4 = await session(120);
    const e = await bookSeat(D(), s4.id, { name: "Cara", contactId: c, source: "manual" });
    expect(await left(pack.id)).toBe(0);
    await cancelSeatByToken(e.cancelToken);
    await cancelSeatByToken(e.cancelToken);
    expect(await left(pack.id)).toBe(1);
  });

  it("a sold pack is usable once its invoice is paid, or when the owner releases it", async () => {
    const { createPack, recordPackPayment, releasePack, consumeCredit } = await import("@/lib/scheduling/packs");
    const { listTaxRates, createTaxRate } = await import("@/lib/money/tax-rates");
    const rate = (await listTaxRates(D()))[0] ?? (await createTaxRate(D(), { name: "VAT", rate_bp: 2000, is_default: true } as Parameters<typeof createTaxRate>[1]));
    const c = await contact("Pat Pack", "pat@example.test");
    const pack = await createPack(D(), { contact_id: c, sessions: 5, price_minor: 10_000, tax_rate_id: rate.id });
    const inv = await sqlOne<{ total_minor: string; tax_minor: string }>(`SELECT total_minor, tax_minor FROM invoices WHERE id = $1`, [pack.invoice_id]);
    expect(Number(inv?.tax_minor)).toBe(Math.round((10_000 * rate.rate_bp) / 10_000));
    expect(await consumeCredit(D(), c, null)).toBeNull();
    const paid = await recordPackPayment(D(), pack.id, { method: "cash" });
    expect(paid.invoice_status).toBe("paid");
    expect(await consumeCredit(D(), c, null)).toBe(pack.id);
    await expect(recordPackPayment(D(), pack.id, { method: "cash" })).rejects.toMatchObject({ status: 409 });

    const c2 = await contact("Quinn Early", "quinn@example.test");
    const early = await createPack(D(), { contact_id: c2, sessions: 2, price_minor: 4_000 });
    expect(await consumeCredit(D(), c2, null)).toBeNull();
    await releasePack(D(), early.id);
    expect(await consumeCredit(D(), c2, null)).toBe(early.id);
  });

  it("a membership unlocks a members-only class and members book a pay-first class without a credit", async () => {
    const { saveAccessRule } = await import("@/lib/memberships/class-access");
    const { bookSeat } = await import("@/lib/scheduling/classes");
    const plan = await sqlOne<{ id: string }>(`SELECT id FROM membership_plans WHERE user_id = $1 AND name = 'Gold'`, [D()]);
    await saveAccessRule(D(), typeId, { mode: "members_only", plan_ids: [plan!.id] }, org.userId);
    const member = await sqlOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND email = 'mia@example.test'`, [D()]);
    const outsider = await contact("Olly Outsider", "olly@example.test");
    const s = await session(30);
    await expect(bookSeat(D(), s.id, { name: "Olly", contactId: outsider, source: "manual" })).rejects.toMatchObject({ code: "members_only" });
    const seat = await bookSeat(D(), s.id, { name: "Mia", contactId: member!.id, source: "manual" });
    expect(seat.packId).toBeNull();
    expect((await sqlOne<{ subscription_id: string | null }>(`SELECT subscription_id FROM class_bookings WHERE id = $1`, [seat.seat.id]))?.subscription_id).not.toBeNull();
    // A public booking only counts an address that was confirmed.
    await expect(bookSeat(D(), s.id, { name: "Mia", email: "mia@example.test", source: "public" })).rejects.toMatchObject({ code: "members_only" });
    await expect(bookSeat(D(), (await session(31)).id, { name: "Mia", email: "mia@example.test", source: "public", provenEmail: "mia@example.test" })).resolves.toBeTruthy();
    await saveAccessRule(D(), typeId, { mode: "open", plan_ids: [] }, org.userId);
  });

  it("enrolling once seats a customer in every session, in one added later, and unenrolling frees only the future ones", async () => {
    const { createRecurringSessions, createSession } = await import("@/lib/scheduling/classes");
    const { enrol, unenrol, seatEnrolmentsInSession } = await import("@/lib/scheduling/enrolments");
    const start = new Date(Date.now() + 2 * 86_400_000);
    const r = await createRecurringSessions(D(), { booking_type_id: typeId, freq: "weekly", weekdays: [start.getUTCDay()], start_date: start.toISOString().slice(0, 10), start_minute: 12 * 60, count: 4, capacity: 5 } as Parameters<typeof createRecurringSessions>[1]);
    expect(r.created.length).toBeGreaterThanOrEqual(3);
    const c = await contact("Sam Student", "sam@example.test");
    const done = await enrol(D(), { recurrence_id: r.recurrenceId, contact_id: c }, org.userId);
    expect(done.seated).toBe(r.created.length);
    const seats = async () => Number((await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM class_bookings WHERE user_id = $1 AND contact_id = $2 AND enrolment_id = $3 AND status = 'booked'`, [D(), c, done.enrolment.id]))?.n);
    expect(await seats()).toBe(r.created.length);
    // Enrolling again, or sweeping, seats nobody twice.
    expect((await enrol(D(), { recurrence_id: r.recurrenceId, contact_id: c }, org.userId)).seated).toBe(0);
    // A session added to the series later seats them too.
    const extra = await createSession(D(), { booking_type_id: typeId, starts_at: hours(24 * 40), recurrence_id: r.recurrenceId } as Parameters<typeof createSession>[1]);
    expect(await seats()).toBe(r.created.length + 1);
    expect((await seatEnrolmentsInSession(D(), extra.id)).seated).toBe(0);
    // The first session has already started: unenrolling keeps that seat and frees the rest.
    await sql(`UPDATE class_sessions SET starts_at = NOW() - INTERVAL '1 hour', ends_at = NOW() WHERE id = $1`, [r.created[0].id]);
    const out = await unenrol(D(), done.enrolment.id, org.userId);
    expect(out.kept).toBe(1);
    expect(out.removed).toBe(r.created.length);
    expect(await seats()).toBe(1);
    // And nothing is seated again afterwards.
    await seatEnrolmentsInSession(D(), extra.id);
    expect(await seats()).toBe(1);
  });

  it("the staff routes check the sign-in, the workspace and the input", async () => {
    const subs = await import("@/app/api/memberships/subscriptions/route");
    const packsRoute = await import("@/app/api/packs/route");
    const packRoute = await import("@/app/api/packs/[id]/route");
    const enrolRoute = await import("@/app/api/scheduling/enrolments/route");
    const enrolOne = await import("@/app/api/scheduling/enrolments/[id]/route");
    const seriesRoute = await import("@/app/api/scheduling/class-series/route");
    const accessRoute = await import("@/app/api/memberships/class-access/[typeId]/route");
    const plan = await sqlOne<{ id: string }>(`SELECT id FROM membership_plans WHERE user_id = $1 AND name = 'Gold'`, [D()]);

    // Add member: a typed new customer, paid in cash.
    const added = await api<{ subscription: { status: string; contact_email: string } | null; invoice_id: string | null }>(subs.POST, "/api/memberships/subscriptions", { method: "POST", json: { plan_id: plan!.id, contact: { name: "Nia New", email: "nia@example.test" }, payment: "cash" }, expect: 201 });
    expect(added.body.subscription).toMatchObject({ status: "active", contact_email: "nia@example.test" });
    await api(subs.POST, "/api/memberships/subscriptions", { method: "POST", json: { plan_id: plan!.id, payment: "cash" }, expect: 400 });
    await api(subs.POST, "/api/memberships/subscriptions", { method: "POST", json: { plan_id: "not-mine", contact: { name: "X", email: "x@example.test" }, payment: "cash" }, expect: 404 });
    // Another workspace cannot be reached through ids.
    const other = await createTestOrg("members15-other");
    setScope(other);
    await api(subs.POST, "/api/memberships/subscriptions", { method: "POST", json: { plan_id: plan!.id, contact: { name: "X", email: "x@example.test" }, payment: "cash" }, expect: 404 });
    await api(accessRoute.PUT, `/api/memberships/class-access/${typeId}`, { method: "PUT", json: { mode: "members_only", plan_ids: [] }, params: { typeId }, expect: 404 });
    setScope(org);
    await cleanupDataIds([other.dataId]);
    // Without sign-in or edit rights.
    setScope(null);
    await api(subs.POST, "/api/memberships/subscriptions", { method: "POST", json: { plan_id: plan!.id, contact: { name: "X", email: "x@example.test" }, payment: "cash" }, expect: 401 });
    setScope(org, { role: "viewer" });
    await api(packsRoute.POST, "/api/packs", { method: "POST", json: { contact: { name: "V", email: "v@example.test" }, sessions: 2 }, expect: 403 });
    setScope(org);

    // Sell a pack: a new customer, with tax, paid by bank transfer.
    const sold = await api<{ pack: { id: string; invoice_status: string; usable: boolean; contact_name: string } }>(packsRoute.POST, "/api/packs", { method: "POST", json: { contact: { name: "Bea Buyer", email: "bea@example.test" }, sessions: 4, price_minor: 8000, valid_days: 60, payment: "bank" }, expect: 201 });
    expect(sold.body.pack).toMatchObject({ invoice_status: "paid", usable: true, contact_name: "Bea Buyer" });
    await api(packsRoute.POST, "/api/packs", { method: "POST", json: { contact: { name: "No Price", email: "np@example.test" }, sessions: 4, payment: "cash" }, expect: 400 });
    const listed = await api<{ packs: Array<{ id: string; contact_name: string }> }>(packsRoute.GET, "/api/packs", { expect: 200 });
    expect(listed.body.packs.find((p) => p.id === sold.body.pack.id)?.contact_name).toBe("Bea Buyer");
    // A pay link needs online payment; without it the pack still exists and the answer says why.
    const linked = await api<{ pack: { id: string }; warning: string | null }>(packsRoute.POST, "/api/packs", { method: "POST", json: { contact: { name: "Lou Link", email: "lou@example.test" }, sessions: 2, price_minor: 3000, payment: "pay_link" }, expect: 201 });
    expect(linked.body.pack.id).toBeTruthy();
    await api(packRoute.POST, `/api/packs/${linked.body.pack.id}`, { method: "POST", json: { action: "release" }, params: { id: linked.body.pack.id }, expect: 200 });
    await api(packRoute.POST, `/api/packs/${linked.body.pack.id}`, { method: "POST", json: { action: "nonsense" }, params: { id: linked.body.pack.id }, expect: 400 });

    // Enrol and unenrol through the routes.
    const series = await api<{ series: Array<{ id: string; upcoming: number }> }>(seriesRoute.GET, "/api/scheduling/class-series", { expect: 200 });
    expect(series.body.series.length).toBeGreaterThan(0);
    const rid = series.body.series[0].id;
    const en = await api<{ enrolment: { id: string }; seated: number }>(enrolRoute.POST, "/api/scheduling/enrolments", { method: "POST", json: { recurrence_id: rid, contact: { name: "Eve Enrol", email: "eve@example.test" } }, expect: 201 });
    expect(en.body.seated).toBeGreaterThan(0);
    await api(enrolRoute.POST, "/api/scheduling/enrolments", { method: "POST", json: { recurrence_id: "nope", contact: { name: "Eve", email: "eve@example.test" } }, expect: 404 });
    const who = await api<{ enrolments: Array<{ id: string; upcoming_seats: number }> }>(enrolRoute.GET, `/api/scheduling/enrolments?recurrence_id=${rid}`, { expect: 200 });
    expect(who.body.enrolments.find((e) => e.id === en.body.enrolment.id)?.upcoming_seats).toBe(en.body.seated);
    const gone = await api<{ removed: number }>(enrolOne.DELETE, `/api/scheduling/enrolments/${en.body.enrolment.id}`, { method: "DELETE", params: { id: en.body.enrolment.id }, expect: 200 });
    expect(gone.body.removed).toBe(en.body.seated);
  });
});
