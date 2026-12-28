/**
 * Audit regressions: one workspace per phone number, limited email codes, field links that stop with their person,
 * domain requests that hold nothing back, calendar links that stop with their maker, and alerts that show at once.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const mail = vi.hoisted(() => ({ result: { success: true, message: "ok" } as { success: boolean; message: string; detail?: string }, codes: [] as string[] }));
vi.mock("@/lib/email-sender", async (original) => ({
  ...(await original<typeof import("@/lib/email-sender")>()),
  sendEmailUnified: vi.fn(async (input: { subject: string }) => {
    mail.codes.push(input.subject.slice(0, 6));
    return mail.result;
  }),
}));

describeDb("audit: access", () => {
  let a: TestOrg;
  let b: TestOrg;

  beforeAll(async () => {
    process.env.RESEND_API_KEY = "test-not-real";
    a = await createTestOrg("audit-a");
    b = await createTestOrg("audit-b");
  });
  afterAll(async () => {
    delete process.env.RESEND_API_KEY;
    vi.unstubAllEnvs();
    await cleanupDataIds([a.dataId, b.dataId]);
  });

  it("gives a phone number to one workspace only and never guesses between two", async () => {
    const { upsertUserIntegrations } = await import("@/lib/user-integrations");
    const { findIntegrationByNumber } = await import("@/lib/twilio-webhook");
    const route = await import("@/app/api/integrations/route");
    const number = `+1555${String(Date.now()).slice(-7)}`;
    const spaced = `${number.slice(0, 2)} (${number.slice(2, 5)}) ${number.slice(5)}`;

    expect((await upsertUserIntegrations(a.dataId, { twilio_from_number: spaced }))?.twilio_from_number).toBe(number);
    expect(await upsertUserIntegrations(b.dataId, { twilio_from_number: number })).toBeNull();
    expect((await findIntegrationByNumber(number))?.user_id).toBe(a.dataId);

    // Neither workspace can type a new number in; the holder keeps its own when saving other settings.
    setScope(b);
    await api(route.PATCH, "/api/integrations", { method: "PATCH", json: { twilio_from_number: number }, expect: 403 });
    await api(route.PATCH, "/api/integrations", { method: "PATCH", json: { twilio_from_number: "+15550001111" }, expect: 403 });
    setScope(a);
    await api(route.PATCH, "/api/integrations", { method: "PATCH", json: { twilio_from_number: number, messaging_auto_reply: true }, expect: 200 });
    await api(route.PATCH, "/api/integrations", { method: "PATCH", json: { email_from_name: "A Ltd" }, expect: 200 });
    expect((await findIntegrationByNumber(number))?.user_id).toBe(a.dataId);

    // Rows left over from before the check: refuse to route rather than pick one.
    await sql(`INSERT INTO user_integrations (user_id, twilio_from_number) VALUES ($1, $2)`, [b.dataId, spaced]);
    expect(await findIntegrationByNumber(number)).toBeNull();

    setScope(b);
    await api(route.PATCH, "/api/integrations", { method: "PATCH", json: { twilio_from_number: "" }, expect: 200 });
    expect((await findIntegrationByNumber(number))?.user_id).toBe(a.dataId);
  });

  it("locks an emailed code after five wrong tries and limits how many are sent", async () => {
    const route = await import("@/app/api/integrations/email/route");
    const { resetRateLimits } = await import("@/lib/request-limits");
    resetRateLimits();
    mail.codes.length = 0;
    setScope(a);
    const send = (email: string, expectStatus: number) => api<{ code?: string }>(route.POST, "/api/integrations/email", { json: { action: "send-code", email }, expect: expectStatus });
    const verify = (code: string, expectStatus: number) => api<{ message: string }>(route.POST, "/api/integrations/email", { json: { action: "verify", code }, expect: expectStatus });

    const first = await send("owner@example.test", 200);
    expect(first.body.code).toBeUndefined();
    const right = mail.codes[0];
    const wrong = right === "111111" ? "222222" : "111111";
    for (let i = 0; i < 5; i++) await verify(wrong, 400);
    expect((await verify(right, 400)).body.message).toMatch(/too many wrong tries/i);

    await send("owner@example.test", 200);
    await verify(mail.codes[1], 200);

    // Three an hour to one address, five an hour from one workspace.
    await send("owner@example.test", 200);
    await send("owner@example.test", 429);
    await send("second@example.test", 200);
    await send("third@example.test", 429);
  });

  it("never hands the code to the person asking on a live server", async () => {
    const route = await import("@/app/api/integrations/email/route");
    const { resetRateLimits } = await import("@/lib/request-limits");
    resetRateLimits();
    setScope(b);
    vi.stubEnv("NODE_ENV", "production");
    mail.result = { success: false, message: "failed", detail: "You can only send testing emails to your own email address (someone@example.test)." };
    const r = await api<{ code?: string; message: string }>(route.POST, "/api/integrations/email", { json: { action: "send-code", email: "victim@example.test" }, expect: 400 });
    expect(r.body.code).toBeUndefined();
    expect(r.body.message).not.toMatch(/@|\d{6}|resend/i);
    expect(await sqlOne(`SELECT 1 AS x FROM user_integrations WHERE user_id = $1 AND email_verify_code IS NOT NULL`, [b.dataId])).toBeNull();
    vi.unstubAllEnvs();
    mail.result = { success: true, message: "ok" };
  });

  it("stops a field link when its person is switched off, instead of showing everyone's day", async () => {
    const { createStaff, deactivateStaff, updateStaff, StaffInputSchema } = await import("@/lib/workforce/staff");
    const { resolveCrewToken } = await import("@/lib/crew");
    const { issueShareToken } = await import("@/lib/share-tokens");
    const link = async (staffId: string | null) => {
      const t = await issueShareToken(a.dataId, "crew", a.orgId, 30);
      if (staffId) await sql(`UPDATE share_tokens SET staff_id = $2 WHERE user_id = $1 AND token_hash = $3`, [a.dataId, staffId, (await import("@/lib/share-tokens")).hashToken(t.token)]);
      return t.token;
    };
    const person = async (name: string) => createStaff(a.dataId, StaffInputSchema.parse({ display_name: name }));
    const [one, two, shared] = [await person("One"), await person("Two"), await link(null)];
    const [first, second] = [await link(one.id), await link(two.id)];
    expect((await resolveCrewToken(first))?.staff_id).toBe(one.id);

    await deactivateStaff(a.dataId, one.id);
    expect(await resolveCrewToken(first)).toBeNull();
    await updateStaff(a.dataId, two.id, { active: false });
    expect(await resolveCrewToken(second)).toBeNull();
    // Switching them back on does not wake the old link.
    await updateStaff(a.dataId, two.id, { active: true });
    expect(await resolveCrewToken(second)).toBeNull();
    expect(await resolveCrewToken(shared)).not.toBeNull();

    // A profile switched off some other way is refused too.
    const three = await person("Three");
    const third = await link(three.id);
    await sql(`UPDATE staff_profiles SET active = FALSE WHERE id = $1`, [three.id]);
    expect(await resolveCrewToken(third)).toBeNull();
  });

  it("does not let an unproved domain request block the business that owns it", async () => {
    const route = await import("@/app/api/sso/domains/route");
    const domain = `acme-${randomUUID().slice(0, 8)}.com`;
    // An invited address proves nothing.
    await sql(`INSERT INTO memberships (id, org_id, user_id, role, status, invited_email) VALUES ($1, $2, $3, 'member', 'active', $4)`, [randomUUID(), a.orgId, `u-${randomUUID()}`, `x@${domain}`]);
    setScope(a);
    await api(route.POST, "/api/sso/domains", { json: { domain }, expect: 403 });

    setScope(a, { email: `old@${domain}` });
    await api(route.POST, "/api/sso/domains", { json: { domain }, expect: 201 });
    setScope(b, { email: `real@${domain}` });
    await api(route.POST, "/api/sso/domains", { json: { domain }, expect: 201 });
    const rows = await sql<{ user_id: string }>(`SELECT user_id FROM sso_domains WHERE domain = $1`, [domain]);
    expect(rows.map((r) => r.user_id)).toEqual([b.dataId]);

    await sql(`UPDATE sso_domains SET verified_at = NOW() WHERE domain = $1`, [domain]);
    setScope(a, { email: `old@${domain}` });
    await api(route.POST, "/api/sso/domains", { json: { domain }, expect: 409 });
  });

  it("replaces a person's calendar link and stops it when they leave", async () => {
    const feed = await import("@/app/api/calendar/feed/route");
    const read = await import("@/app/api/calendar/feed/[token]/route");
    const staff = `u-${randomUUID()}`;
    const membership = randomUUID();
    await sql(`INSERT INTO memberships (id, org_id, user_id, role, status, accepted_at) VALUES ($1, $2, $3, 'member', 'active', NOW())`, [membership, a.orgId, staff]);
    const make = async (userId?: string) => {
      setScope(a, userId ? { role: "member", userId } : {});
      const r = await api<{ url: string }>(feed.POST, "/api/calendar/feed", { json: {}, expect: 200 });
      return r.body.url.split("/").pop()!;
    };
    const open = async (token: string, status: number) => api(read.GET, `/api/calendar/feed/${token}`, { params: { token }, expect: status });

    const owner = await make();
    const old = await make(staff);
    const current = await make(staff);
    await open(old, 404);
    await open(current, 200);
    await open(owner, 200);
    const row = await sqlOne<{ days: string }>(`SELECT (EXTRACT(EPOCH FROM (MAX(expires_at) - NOW())) / 86400)::text AS days FROM share_tokens WHERE user_id = $1 AND kind = 'calfeed'`, [a.dataId]);
    expect(Number(row!.days)).toBeLessThan(366);

    await sql(`UPDATE memberships SET status = 'removed' WHERE id = $1`, [membership]);
    await open(current, 404);
    await open(owner, 200);
  });

  it("shows a new website enquiry in the bell without waiting for the background run", async () => {
    const { notifyNewEnquiry } = await import("@/lib/leads/notify");
    const { countUnreadInApp } = await import("@/lib/notifications/outbox");
    const before = await countUnreadInApp(b.dataId, b.userId);
    await notifyNewEnquiry(b.dataId, { id: randomUUID(), data: { name: "Ana" } });
    expect(await countUnreadInApp(b.dataId, b.userId)).toBe(before + 1);
  });
});
