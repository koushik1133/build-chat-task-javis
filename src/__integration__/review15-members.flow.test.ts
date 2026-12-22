/**
 * Review of members and classes against a real database: what a stranger or a slip at the desk must not be able to do.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const DAY = 86_400_000;

describeDb("members and classes under review", () => {
  let org: TestOrg;
  let planId = "";
  let n = 0;
  const D = () => org.dataId;

  async function classType(mode: "open" | "members_only" | "members_free" | "members_discount"): Promise<string> {
    n += 1;
    const bt = await import("@/app/api/calendar/booking-types/route");
    const id = (await api<{ type: { id: string } }>(bt.POST, "/api/calendar/booking-types", { json: { name: `Class ${n}`, slug: `class-${n}`, duration_minutes: 60, min_notice_minutes: 0, max_days_ahead: 60 }, expect: 201 })).body.type.id;
    if (mode !== "open") {
      const { saveAccessRule } = await import("@/lib/memberships/class-access");
      await saveAccessRule(D(), id, { mode, plan_ids: [], ...(mode === "members_discount" ? { discount_percent: 10 } : {}) }, "test");
    }
    return id;
  }
  async function session(typeId: string, h: number, capacity = 5) {
    const { createSession } = await import("@/lib/scheduling/classes");
    return createSession(D(), { booking_type_id: typeId, starts_at: hours(h), capacity, force: true });
  }
  async function contact(name: string, email: string, phone?: string): Promise<string> {
    const { staffContact } = await import("@/lib/scheduling/staff-contact");
    return staffContact(D(), { name, email, phone });
  }
  async function member(name: string, email: string): Promise<string> {
    const id = await contact(name, email);
    const { addMember } = await import("@/lib/memberships/subscriptions");
    await addMember(D(), { plan_id: planId, contact_id: id, quantity: 1, payment: "cash" });
    return id;
  }

  beforeAll(async () => {
    org = await createTestOrg("review15m");
    setScope(org);
    const cal = await import("@/app/api/calendar/route");
    await api(cal.PATCH, "/api/calendar", { method: "PATCH", json: { timezone: "UTC", rules: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_minute: 0, end_minute: 1440 })) }, expect: 200 });
    const { createPlan, PlanInputSchema } = await import("@/lib/memberships/plans");
    planId = (await createPlan(D(), PlanInputSchema.parse({ name: "Gold", amount_minor: 5000, currency: "USD", interval: "month", interval_count: 1 }))).id;
  });
  afterAll(async () => {
    if (org) await cleanupDataIds([org.dataId]);
  });

  it("a public request cannot book a class that has already started", async () => {
    const { bookSeat } = await import("@/lib/scheduling/classes");
    const s = await session(await classType("open"), -2);
    await expect(bookSeat(D(), s.id, { name: "Late", email: "late@example.test", source: "public" })).rejects.toMatchObject({ code: "closed" });
    // Staff can still put someone on the roster.
    await expect(bookSeat(D(), s.id, { name: "Walk in", email: "walk@example.test", source: "manual", waivePayment: true })).resolves.toBeTruthy();
  });

  it("a members-only waitlist offers the free seat to a member, not to a non-member who could not take it", async () => {
    const { bookSeat, cancelSeat, joinWaitlist } = await import("@/lib/scheduling/classes");
    const typeId = await classType("members_only");
    const first = await member("First", "first@example.test");
    await member("Second", "second@example.test");
    const s = await session(typeId, 48, 1);
    const seat = await bookSeat(D(), s.id, { name: "First", contactId: first, source: "manual" });
    const outsider = await joinWaitlist(D(), { sessionId: s.id, name: "Out Sider", email: "outsider@example.test" });
    const second = await joinWaitlist(D(), { sessionId: s.id, name: "Second", email: "second@example.test" });
    await cancelSeat(D(), seat.seat.id, null);
    const status = async (id: string) => (await sqlOne<{ status: string }>(`SELECT status FROM waitlist_entries WHERE id = $1`, [id]))?.status;
    expect(await status(outsider.id)).toBe("waiting");
    expect(await status(second.id)).toBe("offered");
  });

  it("a member who presses 'use a prepaid session' on a class that is free for members keeps the session", async () => {
    const typeId = await classType("members_free");
    const c = await member("Fran Free", "fran@example.test");
    const { createPack } = await import("@/lib/scheduling/packs");
    const pack = await createPack(D(), { contact_id: c, sessions: 3 });
    const s = await session(typeId, 50);
    const { bookSeat } = await import("@/lib/scheduling/classes");
    const seat = await bookSeat(D(), s.id, { name: "Fran Free", email: "fran@example.test", source: "public" });
    const { creditLinkForSeat, confirmByToken, peekConfirmation } = await import("@/lib/scheduling/confirmations");
    const url = await creditLinkForSeat(D(), s, seat.seat.id, { name: "Fran Free", email: "fran@example.test" });
    const token = new URL(url as string).searchParams.get("confirm") as string;
    expect(await peekConfirmation(D(), token)).toMatchObject({ state: "ok", view: { access: "members_free" } });
    await expect(confirmByToken(D(), token)).resolves.toMatchObject({ kind: "member" });
    expect((await sqlOne<{ remaining: number }>(`SELECT remaining FROM session_packs WHERE id = $1`, [pack.id]))?.remaining).toBe(3);
    expect(await sqlOne(`SELECT pack_id, subscription_id IS NOT NULL AS covered FROM class_bookings WHERE id = $1`, [seat.seat.id])).toMatchObject({ pack_id: null, covered: true });
  });

  it("the confirmation email of a members-only class does not say it spends a prepaid session", async () => {
    const s = await session(await classType("members_only"), 52);
    const { requestSeat } = await import("@/lib/scheduling/confirmations");
    await requestSeat(D(), s.id, { name: "Ask", email: "ask@example.test" });
    const mail = await sqlOne<{ body: string }>(`SELECT body FROM notification_outbox WHERE user_id = $1 AND recipient = 'ask@example.test'`, [D()]);
    expect(mail?.body).toContain("This class is for members");
    expect(mail?.body).not.toContain("prepaid session");
    expect(mail?.body).toContain("?confirm=");
  });

  it("enrolling again with an earlier end date gives back the later seats; removing and enrolling again seats them again", async () => {
    const typeId = await classType("open");
    const { createRecurringSessions } = await import("@/lib/scheduling/classes");
    const day = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
    const { recurrenceId } = await createRecurringSessions(D(), { booking_type_id: typeId, freq: "weekly", weekdays: [new Date(`${day(2)}T12:00:00Z`).getUTCDay()], start_date: day(2), start_minute: 600, count: 3 });
    const c = await contact("Terry Term", "terry@example.test");
    const { enrol, unenrol } = await import("@/lib/scheduling/enrolments");
    const booked = async () => (await sql(`SELECT b.id FROM class_bookings b JOIN class_sessions s ON s.id = b.session_id WHERE b.user_id = $1 AND b.contact_id = $2 AND s.recurrence_id = $3 AND b.status = 'booked'`, [D(), c, recurrenceId])).length;
    const all = await enrol(D(), { recurrence_id: recurrenceId, contact_id: c }, "test");
    expect(all.seated).toBe(3);
    const narrowed = await enrol(D(), { recurrence_id: recurrenceId, contact_id: c, to_date: day(9) }, "test");
    expect(narrowed.enrolment.upcoming_seats).toBe(2);
    expect(await booked()).toBe(2);
    expect((await unenrol(D(), narrowed.enrolment.id, "test")).removed).toBe(2);
    expect(await booked()).toBe(0);
    expect((await enrol(D(), { recurrence_id: recurrenceId, contact_id: c }, "test")).seated).toBe(3);

    // Erasing the person ends the enrolment, so the daily seating does not book them again.
    const { eraseVisitsSubject, exportVisitsSubject } = await import("@/lib/privacy/visits");
    expect((await exportVisitsSubject(D(), c, "terry@example.test")).class_enrolments).not.toHaveLength(0);
    await eraseVisitsSubject(D(), c, "terry@example.test", null, "Erased");
    expect(await sql(`SELECT id FROM class_enrolments WHERE user_id = $1 AND (status = 'active' AND contact_id = $2 OR email = 'terry@example.test' OR name = 'Terry Term')`, [D(), c])).toEqual([]);
  });

  it("a pack sold to a typed-in customer goes to that email, not to whoever shares the phone number or was deleted", async () => {
    const alice = await contact("Alice", "alice@example.test", "+15550100");
    const { POST } = await import("@/app/api/packs/route");
    const sell = async (email: string) => (await api<{ pack: { contact_id: string } }>(POST, "/api/packs", { json: { contact: { name: "Bob", email, phone: "+15550100" }, sessions: 2 }, expect: 201 })).body.pack.contact_id;
    const bob = await sell("bob@example.test");
    expect(bob).not.toBe(alice);
    await sql(`UPDATE crm_contacts SET deleted_at = NOW() WHERE id = $1`, [bob]);
    expect(await sell("bob@example.test")).not.toBe(bob);
  });

  it("a back-dated member who has not paid yet gets the normal retry days, and a welcome when they pay", async () => {
    const c = await contact("Bea Back", "bea@example.test");
    const { addMember } = await import("@/lib/memberships/subscriptions");
    const addedAt = new Date();
    const start = new Date(addedAt.getTime() - 45 * DAY).toISOString().slice(0, 10);
    const out = await addMember(D(), { plan_id: planId, contact_id: c, quantity: 1, payment: "invoice", start_date: start }, addedAt);
    const { billDue } = await import("@/lib/memberships/billing");
    for (const later of [1, 1.05, 1.1, 1.15]) await billDue(100, new Date(addedAt.getTime() + later * DAY + 1000));
    const sub = await sqlOne<{ status: string; next_charge_at: string }>(`SELECT status, next_charge_at FROM customer_subscriptions WHERE id = $1`, [out.subscription_id]);
    expect(sub?.status).toBe("past_due");
    expect(new Date(sub!.next_charge_at).getTime()).toBeGreaterThan(addedAt.getTime() + 2.5 * DAY);
    const { recordPayment } = await import("@/lib/money/invoices");
    await recordPayment({ invoiceId: out.invoice_id as string, provider: "cash", providerRef: "r15", amountMinor: 5000, currency: "USD", status: "succeeded" });
    expect((await sqlOne<{ status: string }>(`SELECT status FROM customer_subscriptions WHERE id = $1`, [out.subscription_id]))?.status).toBe("active");
    expect(await sql(`SELECT id FROM events WHERE user_id = $1 AND type = 'membership.renewed' AND entity_id = $2`, [D(), out.subscription_id])).toEqual([]);
  });

  it("two staff adding the same person at the same moment make one membership and take the cash once", async () => {
    const c = await contact("Twice", "twice@example.test");
    const { addMember } = await import("@/lib/memberships/subscriptions");
    const add = () => addMember(D(), { plan_id: planId, contact_id: c, quantity: 1, payment: "cash" });
    const out = await Promise.allSettled([add(), add()]);
    expect(out.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(out.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "already_member" } });
    expect(await sql(`SELECT id FROM customer_subscriptions WHERE user_id = $1 AND contact_id = $2 AND status <> 'cancelled'`, [D(), c])).toHaveLength(1);
    expect(await sql(`SELECT p.id FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.user_id = $1 AND i.contact_id = $2 AND p.status = 'succeeded'`, [D(), c])).toHaveLength(1);
  });

  it("recording a pack payment twice at once, by two methods, takes the money once", async () => {
    const c = await contact("Pay Twice", "paytwice@example.test");
    const { createPack, recordPackPayment } = await import("@/lib/scheduling/packs");
    const pack = await createPack(D(), { contact_id: c, sessions: 2, price_minor: 4000, currency: "USD" });
    const out = await Promise.allSettled([recordPackPayment(D(), pack.id, { method: "cash" }), recordPackPayment(D(), pack.id, { method: "bank" })]);
    expect(out.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await sql(`SELECT p.id FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.user_id = $1 AND i.contact_id = $2 AND p.status = 'succeeded'`, [D(), c])).toHaveLength(1);
  });
});
