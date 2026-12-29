/**
 * Customers due back: who is listed, and that asking them respects consent and happens once.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const NOW = new Date();
const DAY = 86_400_000;
const GAP = 30;

describeDb("customers due back", () => {
  let org: TestOrg;
  let other: TestOrg;
  const calendar = randomUUID();
  const type = randomUUID();

  const contact = async (dataId: string, name: string) => {
    const id = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, full_name, email) VALUES ($1, $2, $3, $4)`, [id, dataId, name, `${id}@example.com`]);
    return id;
  };
  /** A visit `daysAgo` days ago (negative: ahead). */
  const visit = async (dataId: string, contactId: string, daysAgo: number, status = "confirmed", calendarId = calendar, typeId = type) => {
    const id = randomUUID();
    const start = new Date(NOW.getTime() - daysAgo * DAY);
    await sql(`INSERT INTO bookings (id, user_id, calendar_id, booking_type_id, contact_id, name, starts_at, ends_at, status) VALUES ($1, $2, $3, $4, $5, 'x', $6, $7, $8)`, [
      id, dataId, calendarId, typeId, contactId, start.toISOString(), new Date(start.getTime() + 1_800_000).toISOString(), status,
    ]);
    return id;
  };
  const setUp = async (dataId: string, calendarId: string, typeId: string) => {
    await sql(`INSERT INTO calendars (id, user_id, name, timezone) VALUES ($1, $2, 'Main', 'UTC')`, [calendarId, dataId]);
    await sql(`INSERT INTO booking_types (id, user_id, calendar_id, slug, name, rebook_after_days) VALUES ($1, $2, $3, 'cut', 'Cut', $4)`, [typeId, dataId, calendarId, GAP]);
  };
  const names = async (dataId: string) => (await (await import("@/lib/calendar/due-back")).listDueBack(dataId, { now: NOW })).map((p) => p.name).sort();

  beforeAll(async () => {
    org = await createTestOrg("dueback");
    other = await createTestOrg("dueback2");
    setScope(org);
    await setUp(org.dataId, calendar, type);
  });
  afterAll(async () => {
    setScope(null);
    await cleanupDataIds([org, other].filter(Boolean).map((o) => o.dataId));
  });

  it("lists people from the day they are due, unless a later visit counts", async () => {
    await visit(org.dataId, await contact(org.dataId, "Due"), GAP + 2);
    await visit(org.dataId, await contact(org.dataId, "Today"), GAP, "completed");
    await visit(org.dataId, await contact(org.dataId, "Tomorrow"), GAP - 1);
    const booked = await contact(org.dataId, "Booked");
    await visit(org.dataId, booked, GAP + 5);
    await visit(org.dataId, booked, -3);
    const cancelled = await contact(org.dataId, "Cancelled later");
    await visit(org.dataId, cancelled, GAP + 5);
    await visit(org.dataId, cancelled, 4, "cancelled");
    await visit(org.dataId, await contact(org.dataId, "No show"), GAP + 5, "no_show");
    expect(await names(org.dataId)).toEqual(["Cancelled later", "Due", "Today"]);
  });

  it("keeps workspaces apart", async () => {
    const cal = randomUUID();
    const t = randomUUID();
    await setUp(other.dataId, cal, t);
    const theirs = await visit(other.dataId, await contact(other.dataId, "Theirs"), GAP + 2, "confirmed", cal, t);
    expect(await names(other.dataId)).toEqual(["Theirs"]);
    const { sendDueBack } = await import("@/lib/calendar/due-back-send");
    expect(await sendDueBack(org.dataId, "shop", [theirs], NOW)).toMatchObject({ sent: [], skipped: [{ reason: "not_due" }] });
  });

  it("writes only to people who agreed, and only once", async () => {
    const { recordConsent } = await import("@/lib/privacy/consent");
    const { sendDueBack } = await import("@/lib/calendar/due-back-send");
    const yes = await contact(org.dataId, "Agreed");
    const no = await contact(org.dataId, "Did not agree");
    await recordConsent(org.dataId, { kind: "contact", id: yes }, "marketing_email", "granted", "manual");
    const a = await visit(org.dataId, yes, GAP + 3);
    const b = await visit(org.dataId, no, GAP + 3);
    const [one, two] = await Promise.all([sendDueBack(org.dataId, "shop", [a, b], NOW), sendDueBack(org.dataId, "shop", [a], NOW)]);
    expect(one.sent.length + two.sent.length).toBe(1);
    expect(one.skipped).toContainEqual({ booking_id: b, name: "Did not agree", reason: "no_consent" });
    const mails = await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM notification_outbox WHERE user_id = $1 AND recipient LIKE $2`, [org.dataId, `${yes}@%`]);
    expect(Number(mails!.n)).toBe(1);
    // Nothing was sent to this one, so it can be asked later.
    expect((await sqlOne<{ rebook_reminded_at: string | null }>(`SELECT rebook_reminded_at FROM bookings WHERE id = $1`, [b]))!.rebook_reminded_at).toBeNull();
    expect((await sendDueBack(org.dataId, "shop", [a], NOW)).skipped[0].reason).toBe("already_asked");
  });
});
