/**
 * Automatic billing: rent per tenancy and tuition per enrolment. One invoice per period however often or however
 * many times at once the job runs, late fees once, nothing while switched off, and it stops when the tenancy or
 * enrolment ends.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const DAY = 86_400_000;
const day = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);

describeDb("automatic recurring billing", () => {
  let org: TestOrg;
  const D = () => org.dataId;

  async function contact(name: string, email: string): Promise<string> {
    const route = await import("@/app/api/crm/contacts/route");
    return (await api<{ contact: { id: string } }>(route.POST, "/api/crm/contacts", { json: { full_name: name, email }, expect: 201 })).body.contact.id;
  }

  beforeAll(async () => {
    org = await createTestOrg("billing");
    setScope(org);
  });
  afterAll(async () => {
    if (org) await cleanupDataIds([org.dataId]);
  });

  it("rent: invoiced once, switched off and on again, and nothing after the lease ends", async () => {
    const props = await import("@/app/api/property/properties/route");
    const propertyId = (await api<{ property: { id: string } }>(props.POST, "/api/property/properties", { json: { name: "Oak House", currency: "USD", timezone: "UTC" }, expect: 201 })).body.property.id;
    const units = await import("@/app/api/property/units/route");
    const unitId = (await api<{ unit: { id: string } }>(units.POST, "/api/property/units", { json: { property_id: propertyId, name: "Flat 2", rent_minor: 70_00 }, expect: 201 })).body.unit.id;
    const tenant = await contact("Rita Renter", "rita@example.test");
    const leases = await import("@/app/api/property/leases/route");
    const lease = (await api<{ lease: { id: string; auto_bill: boolean } }>(leases.POST, "x", { json: { unit_id: unitId, contact_id: tenant, start_date: day(-1), frequency: "weekly", auto_bill: false }, expect: 201 })).body.lease;
    expect(lease.auto_bill).toBe(false);
    const one = await import("@/app/api/property/leases/[id]/route");
    const act = (json: Record<string, unknown>, expected = 200) => api<{ lease: { status: string; auto_bill: boolean } }>(one.POST, "x", { json, params: { id: lease.id }, expect: expected });
    await act({ action: "mark_signed", note: "paper copy" });
    const { requireLease, sweepLeases } = await import("@/lib/property/leasing");
    await sweepLeases();
    expect((await requireLease(D(), lease.id)).status).toBe("active");

    const rent = () => sql<{ period_key: string; status: string; invoice_id: string }>(`SELECT period_key, status, invoice_id FROM prop_charges WHERE user_id = $1 AND lease_id = $2 AND kind = 'rent' ORDER BY period_key`, [D(), lease.id]);
    const { runRent } = await import("@/lib/property/rent");
    // Off: the job raises nothing.
    await runRent();
    expect(await rent()).toHaveLength(0);

    // On: billing starts from today, so the week that began yesterday is not billed after the fact.
    expect((await act({ action: "billing", on: true })).body.lease.auto_bill).toBe(true);
    await Promise.all([runRent(), runRent()]);
    await runRent();
    const first = await rent();
    expect(first.map((c) => c.period_key)).toEqual([day(6)]);
    expect(first[0].status).toBe("invoiced");
    const count = async () => Number((await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM invoices WHERE user_id = $1 AND schedule_id LIKE 'prop-charge:%' AND status <> 'void'`, [D()]))?.n);
    expect(await count()).toBe(1);

    // Off again: what was invoiced stays, a later run raises nothing more.
    await act({ action: "billing", on: false });
    await runRent(new Date(Date.now() + 14 * DAY));
    expect(await rent()).toHaveLength(1);
    await act({ action: "billing", on: true });
    await runRent();
    expect(await count()).toBe(1);

    await act({ action: "end", ended_on: day(2) });
    await act({ action: "billing", on: false }, 409);
    await runRent(new Date(Date.now() + 30 * DAY));
    expect((await rent()).filter((c) => c.status === "invoiced").length).toBeLessThanOrEqual(1);
  });

  it("tuition: once per week, one late fee, visible to the customer, and it stops with the enrolment", async () => {
    const cal = await import("@/app/api/calendar/route");
    await api(cal.PATCH, "/api/calendar", { method: "PATCH", json: { timezone: "UTC", rules: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_minute: 0, end_minute: 1440 })) }, expect: 200 });
    const bt = await import("@/app/api/calendar/booking-types/route");
    const typeId = (await api<{ type: { id: string } }>(bt.POST, "/api/calendar/booking-types", { json: { name: "Violin", slug: "violinterm", duration_minutes: 60, min_notice_minutes: 0, max_days_ahead: 90, currency: "USD" }, expect: 201 })).body.type.id;
    const { createRecurringSessions } = await import("@/lib/scheduling/classes");
    const start = new Date(Date.now() + DAY);
    const series = await createRecurringSessions(D(), { booking_type_id: typeId, freq: "weekly", weekdays: [start.getUTCDay()], start_date: start.toISOString().slice(0, 10), start_minute: 12 * 60, count: 8, capacity: 5 } as Parameters<typeof createRecurringSessions>[1]);
    const student = await contact("Vic Violin", "vic@example.test");
    const { enrol, unenrol } = await import("@/lib/scheduling/enrolments");
    const enrolment = (await enrol(D(), { recurrence_id: series.recurrenceId, contact_id: student }, org.userId)).enrolment;

    const route = await import("@/app/api/scheduling/enrolments/[id]/billing/route");
    const body = { amount_minor: 30_00, frequency: "weekly", start_date: day(0), late_fee_kind: "fixed", late_fee_minor: 5_00, late_grace_days: 2 };
    const save = (json: Record<string, unknown>, expected = 200) => api<{ settings: { on: boolean } | null; charges: Array<{ kind: string; invoice_id: string | null; amount_minor: number }>; next: { due_date: string } | null }>(route.PUT, "x", { method: "PUT", json, params: { id: enrolment.id }, expect: expected });

    setScope(org, { role: "viewer" });
    await save(body, 403);
    setScope(org);
    await save({ ...body, amount_minor: 0 }, 400);
    await save({ ...body, start_date: day(-400) }, 422);
    await save({ ...body, late_fee_minor: 0 }, 400);

    const on = (await save(body)).body;
    expect(on.settings?.on).toBe(true);
    // Today and the week inside the lead time.
    expect(on.charges.map((c) => c.amount_minor)).toEqual([30_00, 30_00]);
    expect(on.charges.every((c) => c.invoice_id)).toBe(true);
    expect(on.next?.due_date).toBe(day(14));

    const { runTuition } = await import("@/lib/scheduling/tuition");
    const bills = () => sql<{ id: string; kind: string; period_start: string | null; invoice_id: string; status: string }>(`SELECT id, kind, period_start::text AS period_start, invoice_id, status FROM class_tuition_charges WHERE user_id = $1 ORDER BY due_date, id`, [D()]);
    const invoices = async () => Number((await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM invoices WHERE user_id = $1 AND schedule_id LIKE 'tuition:%' AND status <> 'void'`, [D()]))?.n);
    await Promise.all([runTuition(), runTuition()]);
    await runTuition();
    await save(body);
    expect(await bills()).toHaveLength(2);
    expect(await invoices()).toBe(2);

    // A week later: one more week, once, even from two workers at once.
    const later = new Date(Date.now() + 7 * DAY);
    await Promise.all([runTuition(later), runTuition(later)]);
    await runTuition(later);
    expect((await bills()).filter((b) => b.kind === "tuition")).toHaveLength(3);
    // The first two are past their grace days by then: one late fee each, however often it runs.
    await runTuition(new Date(Date.now() + 12 * DAY));
    await runTuition(new Date(Date.now() + 12 * DAY));
    const fees = (await bills()).filter((b) => b.kind === "late_fee");
    expect(fees).toHaveLength(2);
    expect(fees.every((f) => f.status === "invoiced")).toBe(true);

    const { portalClassFees } = await import("@/lib/scheduling/tuition");
    expect(await portalClassFees(D(), student)).toEqual([expect.objectContaining({ class_name: "Violin", amount_minor: 30_00, frequency: "weekly" })]);

    const before = await bills();
    await unenrol(D(), enrolment.id, org.userId);
    const after = await bills();
    // Weeks that had not started are taken back and their invoices voided; the started one stays.
    expect(after.filter((b) => b.kind === "tuition")).toHaveLength(1);
    expect(after.length).toBeLessThan(before.length);
    expect(await invoices()).toBe(after.length);
    await runTuition(new Date(Date.now() + 40 * DAY));
    expect((await bills()).filter((b) => b.kind === "tuition")).toHaveLength(1);
    expect((await sqlOne<{ status: string }>(`SELECT status FROM class_tuition WHERE id = $1`, [enrolment.id]))?.status).toBe("off");
    expect(await portalClassFees(D(), student)).toEqual([]);
  });
});
