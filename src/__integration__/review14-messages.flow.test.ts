/**
 * Messages to customers: the day-before appointment reminder (once each, opt outs, races, moved bookings, failures), visit
 * reminders after a job moves, class and waitlist mail and pledge reminders in the customer's language, owner statement PDF.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { call, cleanupDataIds, createTestOrg, describeDb, req, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const outbox = vi.hoisted(() => ({ failFor: "" }));
vi.mock("@/lib/notifications/outbox", async (original) => {
  const real = await original<typeof import("@/lib/notifications/outbox")>();
  return {
    ...real,
    enqueueNotification: (async (dataId, input, run) => {
      if (outbox.failFor && input.recipient === outbox.failFor) throw new Error("outbox down");
      return real.enqueueNotification(dataId, input, run);
    }) satisfies typeof real.enqueueNotification,
  };
});

const HOUR = 3_600_000;
const inHours = (n: number): string => new Date(Date.now() + n * HOUR).toISOString();

describeDb("messages to customers", () => {
  let org: TestOrg;
  let calendarId: string;
  let typeId: string;

  const contact = async (name: string, o: { email?: string; phone?: string; language?: string } = {}): Promise<string> => {
    const id = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, full_name, email, phone, language) VALUES ($1,$2,$3,$4,$5,$6)`, [id, org.dataId, name, o.email ?? null, o.phone ?? null, o.language ?? null]);
    return id;
  };
  const booking = async (o: { hours: number; email?: string | null; phone?: string | null; contactId?: string | null; status?: string; bookedHoursAgo?: number; typed?: boolean }): Promise<string> => {
    const id = randomUUID();
    await sql(
      `INSERT INTO bookings (id, user_id, calendar_id, booking_type_id, contact_id, name, email, phone, starts_at, ends_at, status, source, created_at) VALUES ($1,$2,$3,$4,$5,'Ana',$6,$7,$8,$9,$10,'manual',$11)`,
      [id, org.dataId, calendarId, o.typed === false ? null : typeId, o.contactId ?? null, o.email ?? null, o.phone ?? null, inHours(o.hours), inHours(o.hours + 1), o.status ?? "confirmed", inHours(-(o.bookedHoursAgo ?? 72))]
    );
    return id;
  };
  const sent = (id: string) => sql<{ channel: string; recipient: string; subject: string | null; body: string }>(`SELECT channel, recipient, subject, body FROM notification_outbox WHERE user_id = $1 AND data LIKE $2 AND data LIKE '%booking.reminder%'`, [org.dataId, `%${id}%`]);
  const stamped = async (id: string) => Boolean((await sqlOne<{ x: boolean }>(`SELECT reminded_for = starts_at AS x FROM bookings WHERE id = $1`, [id]))?.x);
  const remind = async () => (await import("@/lib/calendar/reminders")).remindUpcomingBookings(new Date(), 500);

  beforeAll(async () => {
    org = await createTestOrg("messages14");
    setScope(org);
    calendarId = randomUUID();
    typeId = randomUUID();
    await sql(`INSERT INTO calendars (id, user_id, name, timezone) VALUES ($1,$2,'Main','Pacific/Auckland')`, [calendarId, org.dataId]);
    await sql(`INSERT INTO booking_types (id, user_id, calendar_id, slug, name) VALUES ($1,$2,$3,'cut','Haircut')`, [typeId, org.dataId, calendarId]);
  });
  afterAll(async () => {
    await sql(`DELETE FROM contact_optouts WHERE user_id = $1`, [org.dataId]);
    await cleanupDataIds([org.dataId]);
  });

  it("reminds once, whoever asks and however often, in the calendar's timezone", async () => {
    const id = await booking({ hours: 20, email: "ana@example.test" });
    const runs = await Promise.all([remind(), remind(), remind()]);
    expect(runs.reduce((n, r) => n + r.reminded, 0)).toBeGreaterThanOrEqual(1);
    await remind();
    const rows = await sent(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ channel: "email", recipient: "ana@example.test" });
    const local = new Intl.DateTimeFormat("en-US", { timeZone: "Pacific/Auckland", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date((await sqlOne<{ starts_at: Date }>(`SELECT starts_at FROM bookings WHERE id = $1`, [id]))?.starts_at ?? 0));
    expect(rows[0].subject).toContain(local);
    expect(rows[0].subject).toContain("Haircut");
    expect(await stamped(id)).toBe(true);
  });

  it("skips cancelled, past, far and freshly made bookings, and visits their job reminds about", async () => {
    const ids = [
      await booking({ hours: 10, email: "x@example.test", status: "cancelled" }),
      await booking({ hours: -2, email: "x@example.test" }),
      await booking({ hours: 40, email: "x@example.test" }),
      await booking({ hours: 10, email: "x@example.test", bookedHoursAgo: 1 }),
      await booking({ hours: 10 }),
    ];
    const withJob = await booking({ hours: 12, email: "x@example.test" });
    await sql(`INSERT INTO service_jobs (id, user_id, number, title, priority, status, assigned_staff_ids, checklist, parts, labour_minutes, booking_id, scheduled_start, created_at, updated_at) VALUES ($1,$2,'JT-1','T','normal','scheduled','[]','[]','[]',0,$3,$4,NOW(),NOW())`, [randomUUID(), org.dataId, withJob, inHours(60)]);
    await remind();
    for (const id of [...ids, withJob]) expect(await sent(id)).toHaveLength(0);
  });

  it("respects opt outs: another channel if there is one, otherwise nothing, and the booking leaves the queue", async () => {
    const c1 = await contact("Ben", { email: "ben@example.test", phone: "+1 555 010 2001" });
    await sql(`INSERT INTO contact_optouts (user_id, contact_id, channel) VALUES ($1,$2,'email')`, [org.dataId, c1]);
    const texted = await booking({ hours: 20, email: "ben@example.test", phone: "+1 555 010 2001", contactId: c1 });
    await sql(`INSERT INTO contact_optouts (user_id, phone, email, channel) VALUES ($1,'+15550102002','cy@example.test','all')`, [org.dataId]);
    const nothing = await booking({ hours: 20, email: "CY@example.test", phone: "+1 (555) 010-2002" });
    await sql(`INSERT INTO messaging_conversations (id, user_id, channel, from_number, messages) VALUES ($1,$2,'sms','+15550102003',$3)`, [randomUUID(), org.dataId, JSON.stringify([{ role: "user", content: "STOP" }])]);
    const stopped = await booking({ hours: 20, phone: "+1 555 010 2003" });
    await remind();
    expect(await sent(texted)).toMatchObject([{ channel: "sms", recipient: "+1 555 010 2001" }]);
    expect(await sent(nothing)).toHaveLength(0);
    expect(await sent(stopped)).toHaveLength(0);
    expect(await stamped(nothing)).toBe(true);
    expect(await stamped(stopped)).toBe(true);
  });

  it("a moved booking is reminded of its new time, and a failed send is tried again", async () => {
    const id = await booking({ hours: 20, email: "dee@example.test", typed: false });
    outbox.failFor = "dee@example.test";
    expect((await remind()).failed).toBeGreaterThanOrEqual(1);
    expect(await stamped(id)).toBe(false);
    outbox.failFor = "";
    await remind();
    expect(await sent(id)).toHaveLength(1);
    const { rescheduleBooking } = await import("@/lib/calendar/booking");
    await rescheduleBooking(org.dataId, id, inHours(23), "staff");
    await Promise.all([remind(), remind()]);
    expect(await sent(id)).toHaveLength(2);
    await remind();
    expect(await sent(id)).toHaveLength(2);
  });

  it("a job moved to another day is reminded again, unless only its crew changed", async () => {
    const { remindUpcomingJobs, scheduleJob } = await import("@/lib/scheduling/jobs");
    const c = await contact("Eva", { email: "eva@example.test", language: "de" });
    const id = randomUUID();
    await sql(`INSERT INTO service_jobs (id, user_id, number, contact_id, title, priority, status, assigned_staff_ids, checklist, parts, labour_minutes, scheduled_start, scheduled_end, created_at, updated_at) VALUES ($1,$2,'JT-2',$3,'Boiler','normal','scheduled','[]','[]','[]',0,$4,$5,NOW(),NOW())`, [id, org.dataId, c, inHours(5), inHours(6)]);
    const mails = () => sql<{ subject: string; body: string }>(`SELECT subject, body FROM notification_outbox WHERE user_id = $1 AND recipient = 'eva@example.test' AND data LIKE '%job.reminder%'`, [org.dataId]);
    await Promise.all([remindUpcomingJobs(), remindUpcomingJobs()]);
    expect(await mails()).toHaveLength(1);
    expect((await mails())[0].body).toContain("Ihr Termin für Boiler");
    const start = (await sqlOne<{ s: Date }>(`SELECT scheduled_start AS s FROM service_jobs WHERE id = $1`, [id]))?.s as Date;
    await scheduleJob(org.dataId, id, { scheduled_start: start.toISOString(), force: true });
    await remindUpcomingJobs();
    expect(await mails()).toHaveLength(1);
    await scheduleJob(org.dataId, id, { scheduled_start: inHours(9), force: true });
    await remindUpcomingJobs();
    expect(await mails()).toHaveLength(2);
  });

  it("class reminders, cancellations and waitlist offers are in the customer's language", async () => {
    const { cancelSession, promoteWaitlist, remindUpcomingClasses } = await import("@/lib/scheduling/classes");
    const c = await contact("Flo", { email: "flo@example.test", language: "fr" });
    const session = randomUUID();
    await sql(`INSERT INTO class_sessions (id, user_id, booking_type_id, starts_at, ends_at, capacity, booked_count, waitlist_count, status, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,5,1,1,'scheduled',NOW(),NOW())`, [session, org.dataId, typeId, inHours(6), inHours(7)]);
    await sql(`INSERT INTO class_bookings (id, user_id, session_id, contact_id, name, email, status, source, created_at, updated_at) VALUES ($1,$2,$3,$4,'Flo','flo@example.test','booked','manual',NOW(),NOW())`, [randomUUID(), org.dataId, session, c]);
    await sql(`INSERT INTO waitlist_entries (id, user_id, session_id, contact_id, name, email, position, status, created_at, updated_at) VALUES ($1,$2,$3,$4,'Flo','flo@example.test',1,'waiting',NOW(),NOW())`, [randomUUID(), org.dataId, session, c]);
    await promoteWaitlist(org.dataId, session);
    await Promise.all([remindUpcomingClasses(), remindUpcomingClasses()]);
    await cancelSession(org.dataId, session, "Maladie");
    const of = (kind: string) => sql<{ subject: string; body: string }>(`SELECT subject, body FROM notification_outbox WHERE user_id = $1 AND recipient = 'flo@example.test' AND data LIKE $2`, [org.dataId, `%${kind}%`]);
    expect((await of("class.reminder")).map((m) => m.body)).toEqual([expect.stringContaining("Nous vous rappelons que Haircut commence")]);
    expect((await of("class.session_cancelled"))[0].body).toContain("Motif : Maladie");
    const offer = (await of("waitlist.offer"))[0];
    expect(offer.subject).toContain("Une place s'est libérée");
    expect(offer.body).toMatch(/classes\?claim=[A-Za-z0-9_-]+/);
  });

  it("pledge reminders are in the donor's language, once", async () => {
    const { sendPledgeReminders } = await import("@/lib/fundraising/pledges");
    const c = await contact("Gio", { email: "gio@example.test", language: "ja" });
    await sql(`INSERT INTO fund_pledges (id, user_id, contact_id, total_minor, currency, schedule, installments, start_date, next_due_at, fulfilled_minor, status, amount_scale) VALUES ($1,$2,$3,1200,'JPY','once',1,$4,$4,0,'open',0)`, [randomUUID(), org.dataId, c, inHours(24)]);
    await Promise.all([sendPledgeReminders(500), sendPledgeReminders(500)]);
    const mails = await sql<{ subject: string; body: string }>(`SELECT subject, body FROM notification_outbox WHERE user_id = $1 AND recipient = 'gio@example.test'`, [org.dataId]);
    expect(mails).toHaveLength(1);
    expect(mails[0].body).toContain("Gio 様");
    expect(mails[0].body).toContain("1,200");
  });

  it("an owner statement downloads as a PDF for people with billing access in the same workspace", async () => {
    const r = await import("@/app/api/property/owner-statements/[id]/route");
    const [prop, owner, id] = [randomUUID(), randomUUID(), randomUUID()];
    await sql(`INSERT INTO prop_properties (id, user_id, name, kind, currency, timezone) VALUES ($1,$2,'Mill House','residential','JPY','UTC')`, [prop, org.dataId]);
    await sql(`INSERT INTO prop_owners (id, user_id, name) VALUES ($1,$2,'Ana Owner')`, [owner, org.dataId]);
    await sql(`INSERT INTO prop_owner_statements (id, user_id, owner_id, property_id, period_key, currency, share_bp, collected_minor, fee_minor, costs_minor, net_minor, opening_minor, payable_minor, lines, status, created_by) VALUES ($1,$2,$3,$4,'2026-10','JPY',10000,120000,12000,0,108000,0,108000,'[]','final','x')`, [id, org.dataId, owner, prop]);
    const get = () => call(r.GET, req(`/api/property/owner-statements/${id}?format=pdf`), { id });
    const ok = await get();
    expect(ok.status).toBe(200);
    expect(ok.res.headers.get("content-type")).toBe("application/pdf");
    const other = await createTestOrg("messages14-other");
    setScope(other);
    expect((await get()).status).toBe(404);
    setScope(null);
    expect((await get()).status).toBe(401);
    setScope(org);
    await cleanupDataIds([other.dataId]);
  });
});
