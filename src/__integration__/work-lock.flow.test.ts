/** Two people doing the same thing at the same moment: only one goes ahead. Repeated, because a race shows up now and then. */
import { randomUUID } from "crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));

const ROUNDS = 25;

describeDb("one at a time", () => {
  let org: TestOrg;
  const D = () => org.dataId;
  beforeAll(async () => {
    org = await createTestOrg("worklock");
  });
  afterAll(() => cleanupDataIds([org.dataId]));

  const contact = async (n: number) => {
    const id = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, full_name, email) VALUES ($1, $2, $3, $4)`, [id, D(), `Person ${n}`, `p${n}@example.test`]);
    return id;
  };

  it("adds the same member once and takes the cash once, every time", async () => {
    const { createPlan, PlanInputSchema } = await import("@/lib/memberships/plans");
    const { addMember } = await import("@/lib/memberships/subscriptions");
    const plan = await createPlan(D(), PlanInputSchema.parse({ name: "Lock plan", amount_minor: 5000, currency: "USD", interval: "month", interval_count: 1 }));
    for (let n = 0; n < ROUNDS; n++) {
      const c = await contact(n);
      const add = async (later: number) => {
        await new Promise((r) => setTimeout(r, later));
        return addMember(D(), { plan_id: plan.id, contact_id: c, quantity: 1, payment: "cash" });
      };
      const out = await Promise.allSettled([add(0), add(n), add(n * 2)]);
      expect(out.filter((r) => r.status === "fulfilled"), `round ${n}`).toHaveLength(1);
      for (const r of out) if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "already_member" });
      expect(await sql(`SELECT id FROM customer_subscriptions WHERE user_id = $1 AND contact_id = $2`, [D(), c])).toHaveLength(1);
      expect(await sql(`SELECT p.id FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.user_id = $1 AND i.contact_id = $2 AND p.status = 'succeeded'`, [D(), c])).toHaveLength(1);
    }
    expect(await sql(`SELECT key FROM system_state WHERE key LIKE $1`, [`lock:membership:${D()}%`])).toEqual([]);
  }, 60_000);

  it("never sells more places than a plan has, whoever joins at the same moment", async () => {
    const { createPlan, PlanInputSchema } = await import("@/lib/memberships/plans");
    const { addMember, changeSubscription, subscribe } = await import("@/lib/memberships/subscriptions");
    const mk = (name: string, max_members: number | null) => createPlan(D(), PlanInputSchema.parse({ name, amount_minor: 5000, currency: "USD", interval: "month", interval_count: 1, max_members }));
    const wide = await mk("Wide plan", null);
    const join = (slug: string, who: string) => subscribe(D(), slug, { contact: { name: who, email: `${who}@example.test` }, quantity: 1, consent: { terms: true } });
    const settled = async (planId: string, work: Array<Promise<unknown>>, label: string) => {
      const out = await Promise.allSettled(work);
      expect(out.filter((r) => r.status === "fulfilled"), label).toHaveLength(1);
      for (const r of out) if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "plan_full" });
      expect(await sql(`SELECT id FROM customer_subscriptions WHERE plan_id = $1 AND status <> 'cancelled'`, [planId])).toHaveLength(1);
    };
    for (let n = 0; n < ROUNDS; n++) {
      const one = await mk(`One place ${n}`, 1);
      await settled(one.id, [0, 1, 2].map((i) => join(one.slug, `j${n}-${i}`)), `public round ${n}`);
      const mixed = await mk(`Mixed ${n}`, 1);
      const mover = await addMember(D(), { plan_id: wide.id, contact_id: await contact(5000 + n), quantity: 1, payment: "cash" });
      const added = await contact(6000 + n);
      await settled(
        mixed.id,
        [join(mixed.slug, `m${n}`), addMember(D(), { plan_id: mixed.id, contact_id: added, quantity: 1, payment: "cash" }), changeSubscription(D(), mover.subscription_id, { planSlug: mixed.slug })],
        `mixed round ${n}`
      );
    }
    // Someone whose own unpaid sign-up holds the last place is not told the plan is full by staff adding them.
    const last = await mk("Last place", 1);
    await join(last.slug, "holder");
    const added = await addMember(D(), { plan_id: last.id, contact: { name: "Holder", email: "holder@example.test" }, quantity: 1, payment: "cash" });
    expect(added.status).toBe("active");
    expect(await sql(`SELECT key FROM system_state WHERE key LIKE $1`, [`lock:membership%:${D()}%`])).toEqual([]);
  }, 120_000);

  it("enrols the same customer in a class once, with one seat a session, every time", async () => {
    setScope(org);
    const cal = await import("@/app/api/calendar/route");
    await api(cal.PATCH, "/api/calendar", { method: "PATCH", json: { timezone: "UTC", rules: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_minute: 0, end_minute: 1440 })) }, expect: 200 });
    const bt = await import("@/app/api/calendar/booking-types/route");
    const typeId = (await api<{ type: { id: string } }>(bt.POST, "/api/calendar/booking-types", { json: { name: "Yoga", slug: "yoga-lock", duration_minutes: 60, min_notice_minutes: 0, max_days_ahead: 60 }, expect: 201 })).body.type.id;
    const { createRecurringSessions } = await import("@/lib/scheduling/classes");
    const { enrol } = await import("@/lib/scheduling/enrolments");
    const start = new Date(Date.now() + 2 * 86_400_000);
    const series = await createRecurringSessions(D(), { booking_type_id: typeId, freq: "weekly", weekdays: [start.getUTCDay()], start_date: start.toISOString().slice(0, 10), start_minute: 12 * 60, count: 3, capacity: 100 } as Parameters<typeof createRecurringSessions>[1]);
    for (let n = 0; n < ROUNDS; n++) {
      const c = await contact(1000 + n);
      const one = () => enrol(D(), { recurrence_id: series.recurrenceId, contact_id: c }, org.userId);
      const out = await Promise.all([one(), one(), one()]);
      expect(new Set(out.map((r) => r.enrolment.id)).size, `round ${n}`).toBe(1);
      expect(await sql(`SELECT id FROM class_enrolments WHERE user_id = $1 AND contact_id = $2`, [D(), c])).toHaveLength(1);
      expect(await sql(`SELECT id FROM class_bookings WHERE user_id = $1 AND contact_id = $2 AND status = 'booked'`, [D(), c])).toHaveLength(series.created.length);
    }
  }, 60_000);

  it("waits for the holder, gives up when told not to wait, frees the lock after an error, and passes a dead holder", async () => {
    const { WorkLockedError, withWorkLock } = await import("@/lib/system/work-lock");
    const name = `test:${randomUUID()}`;
    const order: string[] = [];
    const slow = (label: string) => async () => {
      order.push(`${label} in`);
      await new Promise((r) => setTimeout(r, 250));
      order.push(`${label} out`);
    };
    const first = withWorkLock(name, slow("a"));
    await vi.waitFor(() => expect(order).toContain("a in"));
    await expect(withWorkLock(name, slow("b"))).rejects.toBeInstanceOf(WorkLockedError);
    await Promise.all([first, withWorkLock(name, slow("c"), 5_000)]);
    expect(order).toEqual(["a in", "a out", "c in", "c out"]);
    await expect(withWorkLock(name, async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    await sql(`INSERT INTO system_state (key, value, updated_at) VALUES ($1, 'gone', NOW() - INTERVAL '10 minutes')`, [`lock:${name}`]);
    expect(await withWorkLock(name, async () => "done")).toBe("done");
    expect(await sql(`SELECT key FROM system_state WHERE key = $1`, [`lock:${name}`])).toEqual([]);
  });
});
