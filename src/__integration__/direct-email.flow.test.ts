/**
 * Email that goes out while somebody waits (codes, confirmation links, replies to enquiries), the daily limit it counts
 * towards, and posts that are on their way to a network.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));
const mail = vi.hoisted(() => ({ sent: [] as { to: string; html: string }[], up: true, during: null as null | (() => Promise<unknown>) }));
vi.mock("@/lib/email-sender", async (orig) => ({
  ...(await orig<typeof import("@/lib/email-sender")>()),
  sendEmailUnified: async (m: { to: string; html: string }) => {
    if (!mail.up) return { success: false, message: "Resend failed", detail: "down" };
    mail.sent.push({ to: m.to, html: m.html });
    await mail.during?.();
    return { success: true, message: "ok" };
  },
}));

import { LOWEST_LIMIT } from "@/lib/notifications/limits";

const uniq = () => randomUUID().slice(0, 8);
const ip = () => ({ "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 250) + 1}` });

describeDb("email sent while somebody waits", () => {
  let org: TestOrg;

  beforeAll(async () => { org = await createTestOrg("direct"); });
  beforeEach(() => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("NODE_ENV", "production");
    setScope(org);
    mail.sent.length = 0;
    mail.up = true;
    mail.during = null;
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await sql(`DELETE FROM social_posts WHERE user_id = $1`, [org.dataId]);
    await sql(`DELETE FROM user_integrations WHERE user_id = $1`, [org.dataId]);
    await cleanupDataIds([org.dataId]);
  });

  it("privacy request codes go out at once; a failed send says so and changes nothing", async () => {
    const contactId = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, full_name, email) VALUES ($1, $2, 'Dana', $3)`, [contactId, org.dataId, `dana-${uniq()}@client.co`]);
    const requests = await import("@/app/api/privacy/requests/route");
    const verify = await import("@/app/api/privacy/requests/[id]/verify/route");
    const { id } = (await api<{ request: { id: string } }>(requests.POST, "/api/privacy/requests", { json: { subject_kind: "contact", subject_id: contactId, kind: "access" }, expect: 201 })).body.request;
    const post = (json: object, expected: number) => api<{ error?: string }>(verify.POST, `/api/privacy/requests/${id}/verify`, { json, params: { id }, expect: expected });

    mail.up = false;
    expect((await post({}, 503)).body.error).toMatch(/could not be emailed/);
    expect(await sqlOne(`SELECT status, export_token_hash FROM dsr_requests WHERE id = $1`, [id])).toEqual({ status: "received", export_token_hash: null });

    mail.up = true;
    await post({}, 200);
    const code = /code is:\s*(\d{6})/.exec(mail.sent[0].html)![1];
    const kept = await sqlOne<{ status: string; body: string | null }>(`SELECT status, body FROM notification_outbox WHERE user_id = $1 AND data LIKE '%dsr_otp%'`, [org.dataId]);
    expect(kept).toEqual({ status: "sent", body: null });

    // A later send that fails leaves the code already in the inbox working.
    mail.up = false;
    await post({}, 503);
    await post({ code }, 200);

    // Closed by somebody else while the email was on its way: it stays closed.
    mail.up = true;
    mail.during = () => sql(`UPDATE dsr_requests SET status = 'rejected' WHERE id = $1`, [id]);
    await post({}, 400);
    expect(await sqlOne(`SELECT status, export_token_hash FROM dsr_requests WHERE id = $1`, [id])).toEqual({ status: "rejected", export_token_hash: null });
  });

  it("supporter page links go out at once, and a failed send reads the same for every address", async () => {
    const campaigns = await import("@/app/api/fundraising/campaigns/route");
    const pages = await import("@/app/api/give/[org]/[campaign]/pages/route");
    const one = await import("@/app/api/give/[org]/[campaign]/pages/[page]/route");
    const { slug, id } = (await api<{ campaign: { slug: string; id: string } }>(campaigns.POST, "/api/fundraising/campaigns", { json: { title: `Run ${uniq()}`, goal_minor: 100_000, currency: "USD", status: "active", allow_peer_pages: true }, expect: 201 })).body.campaign;
    const start = async (email: string, title: string) => {
      const r = await api<{ slug?: string }>(pages.POST, `/api/give/${org.slug}/${slug}/pages`, { json: { owner: { name: "Sam", email }, title, goal_minor: 1000 }, params: { org: org.slug, campaign: slug }, headers: ip() });
      return { status: r.status, body: r.body };
    };
    const busy = `busy-${uniq()}@client.co`;
    const fresh = `new-${uniq()}@client.co`;
    for (const t of ["One", "Two", "Three"]) expect((await start(busy, t)).status).toBe(202);
    expect(mail.sent).toHaveLength(3);
    const [, pageSlug, token] = /\/p\/([a-z0-9-]+)\?verify=([A-Za-z0-9_-]+)/.exec(mail.sent[2].html) as RegExpExecArray;

    mail.up = false;
    const known = await start(busy, "Again");
    const unknown = await start(fresh, "Again");
    expect(known).toEqual(unknown);
    expect(known).toMatchObject({ status: 503, body: { error: "email_unavailable" } });
    expect(await sql(`SELECT id FROM fund_pages WHERE campaign_id = $1 AND owner_email = $2`, [id, fresh])).toHaveLength(0);

    // The link already in the inbox still works, and the next try gets the address it asked for.
    mail.up = true;
    await api(one.POST, `/api/give/${org.slug}/${slug}/pages/${pageSlug}`, { json: { token }, params: { org: org.slug, campaign: slug, page: pageSlug }, headers: ip(), expect: 200 });
    expect(await start(fresh, "Again")).toMatchObject({ status: 202, body: { slug: "sam-again" } });
  });

  it("enquiry emails, agent emails and older automations share the workspace's daily limit", async () => {
    const send = await import("@/app/api/leads/send/route");
    const reply = await import("@/app/api/leads/reply/route");
    await import("@/lib/agents/tools/comms");
    const { getTool } = await import("@/lib/agents/registry");
    const { executeAutomationAction } = await import("@/lib/automation-executor");
    const lead = randomUUID();
    await sql(`INSERT INTO site_leads (id, site_id, user_id, data, status) VALUES ($1, $2, $3, $4, 'new')`, [lead, randomUUID(), org.dataId, JSON.stringify({ name: "Ana", email: "ana@client.co" })]);
    const byAgent = () => getTool("comms.send_email")!.run({ userId: org.dataId } as never, { to: "b@client.co", subject: "s", body: "b" });
    const byAutomation = () => executeAutomationAction("Send Email", { to: "c@client.co", subject: "s", message: "m" }, { workflow_name: "w", trigger: "t", user_id: org.dataId }, null);
    const count = async () => Number((await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM notification_outbox WHERE user_id = $1 AND channel = 'email' AND status = 'sent'`, [org.dataId]))?.n);

    const before = await count();
    await api(send.POST, "/api/leads/send", { json: { leadId: lead, subject: "s", body: "b" }, expect: 200 });
    await api(reply.POST, "/api/leads/reply", { json: { leadId: lead, channel: "email", body: "b" }, expect: 200 });
    expect((await byAgent()).ok).toBe(true);
    expect((await byAutomation()).success).toBe(true);
    expect(await count()).toBe(before + 4);

    // Up to the limit, and one more is refused on every path.
    await sql(
      `INSERT INTO notification_outbox (id, user_id, channel, recipient, subject, status, attempts, scheduled_at, sent_at)
       SELECT $1 || i, $2, 'email', 'old@client.co', 's', 'sent', 1, NOW(), NOW() FROM generate_series(1, $3::int) i`,
      [`${randomUUID()}-`, org.dataId, LOWEST_LIMIT.email - before - 4]
    );
    await sql(`UPDATE site_leads SET status = 'new', sent_at = NULL WHERE id = $1`, [lead]);
    mail.sent.length = 0;
    expect((await api<{ error: string }>(send.POST, "/api/leads/send", { json: { leadId: lead, subject: "s", body: "b" }, expect: 429 })).body.error).toMatch(/limit of 300 emails a day/);
    await api(reply.POST, "/api/leads/reply", { json: { leadId: lead, channel: "email", body: "b" }, expect: 429 });
    expect(await byAgent()).toMatchObject({ ok: false, error: expect.stringMatching(/limit of 300/) });
    expect(await byAutomation()).toMatchObject({ success: false, message: expect.stringMatching(/limit of 300/) });
    expect(mail.sent).toEqual([]);
    expect((await sqlOne<{ status: string }>(`SELECT status FROM site_leads WHERE id = $1`, [lead]))?.status).toBe("new");

    // Yesterday's mail no longer counts.
    await sql(`UPDATE notification_outbox SET sent_at = NOW() - INTERVAL '25 hours' WHERE user_id = $1`, [org.dataId]);
    expect((await byAgent()).ok).toBe(true);
  });

  it("emails sent at the same moment cannot pass the daily limit together, and a failed one is not counted", async () => {
    const { sendDirectEmail } = await import("@/lib/notifications/direct");
    const count = async () => Number((await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM notification_outbox WHERE user_id = $1 AND channel = 'email' AND status = 'sent' AND sent_at > NOW() - INTERVAL '24 hours'`, [org.dataId]))?.n);
    const one = () => sendDirectEmail(org.dataId, "test.email", { to: "many@client.co", subject: "s", html: "h" });
    await sql(`DELETE FROM notification_outbox WHERE user_id = $1 AND channel = 'email'`, [org.dataId]);
    await sql(
      `INSERT INTO notification_outbox (id, user_id, channel, recipient, subject, status, attempts, scheduled_at, sent_at)
       SELECT $1 || i, $2, 'email', 'old@client.co', 's', 'sent', 1, NOW(), NOW() FROM generate_series(1, $3::int) i`,
      [`${randomUUID()}-`, org.dataId, LOWEST_LIMIT.email - 1]
    );
    mail.up = false;
    expect((await one()).success).toBe(false);
    expect(await count()).toBe(LOWEST_LIMIT.email - 1);

    mail.up = true;
    await Promise.all(Array.from({ length: 10 }, one));
    expect(mail.sent.length).toBeLessThanOrEqual(1);
    expect(await count()).toBe(LOWEST_LIMIT.email - 1 + mail.sent.length);

    // On its own, the last email of the day still goes out, and the next one does not.
    if (mail.sent.length === 0) expect((await one()).success).toBe(true);
    expect(await one()).toMatchObject({ success: false, limited: true });
    expect(await count()).toBe(LOWEST_LIMIT.email);
  });

  it("a post on its way to the network cannot be edited, rescheduled or deleted", async () => {
    const route = await import("@/app/api/social/posts/[id]/route");
    await import("@/lib/agents/tools/social");
    const { getTool } = await import("@/lib/agents/registry");
    const id = randomUUID();
    const url = `/api/social/posts/${id}`;
    const patch = (json: object, expected: number) => api<{ code?: string; post?: { caption: string } | null }>(route.PATCH, url, { method: "PATCH", json, params: { id }, expect: expected });
    const remove = (expected: number) => api(route.DELETE, url, { method: "DELETE", params: { id }, expect: expected });
    await sql(`INSERT INTO social_posts (id, user_id, platform, caption, status, scheduled_at) VALUES ($1, $2, 'x', 'hi', 'publishing', NOW())`, [id, org.dataId]);
    expect((await patch({ status: "scheduled" }, 409)).body.code).toBe("publishing");
    await patch({ caption: "new" }, 409);
    await remove(409);
    expect((await getTool("social.publish_post")!.run({ userId: org.dataId } as never, { id })).ok).toBe(false);
    expect(await sqlOne(`SELECT caption, status FROM social_posts WHERE id = $1`, [id])).toEqual({ caption: "hi", status: "publishing" });

    await sql(`UPDATE social_posts SET status = 'failed' WHERE id = $1`, [id]);
    await patch({ status: "publishing" }, 400);

    // Approved from a page opened before it went out: it must not go out again.
    await sql(`UPDATE social_posts SET status = 'published' WHERE id = $1`, [id]);
    expect((await patch({ status: "scheduled", scheduled_at: new Date().toISOString() }, 409)).body.code).toBe("published");
    expect(await sqlOne(`SELECT status FROM social_posts WHERE id = $1`, [id])).toEqual({ status: "published" });
    expect((await patch({ caption: "new" }, 200)).body.post?.caption).toBe("new");
    await remove(200);
    expect(await sqlOne(`SELECT id FROM social_posts WHERE id = $1`, [id])).toBeNull();
  });

  it("shows texts as live to a workspace with its own phone account", async () => {
    const outbox = await import("@/app/api/notifications/outbox/route");
    const preferences = await import("@/app/api/notifications/preferences/route");
    const campaigns = await import("@/app/api/marketing/campaigns/route");
    const system = await import("@/app/api/system/status/route");
    const sms = async () => [
      (await api<{ channels: { sms: string } }>(outbox.GET, "/api/notifications/outbox", { expect: 200 })).body.channels.sms,
      (await api<{ channel_status: { sms: string } }>(preferences.GET, "/api/notifications/preferences", { expect: 200 })).body.channel_status.sms,
      (await api<{ channels: { sms: string } }>(campaigns.GET, "/api/marketing/campaigns", { expect: 200 })).body.channels.sms,
      (await api<{ providers: { sms: string } }>(system.GET, "/api/system/status", { expect: 200 })).body.providers.sms,
    ];
    vi.stubEnv("TWILIO_ACCOUNT_SID", "");
    expect(await sms()).toEqual(Array(4).fill("simulated"));
    await sql(`INSERT INTO user_integrations (user_id, twilio_sid, twilio_auth_token, twilio_from_number) VALUES ($1, 'AC1', 't', '+15550100')`, [org.dataId]);
    expect(await sms()).toEqual(Array(4).fill("live"));
  });

  it("takes the older spellings of a time and stores the moment they name", async () => {
    const incidents = await import("@/app/api/privacy/incidents/route");
    const incident = await import("@/app/api/privacy/incidents/[id]/route");
    const tasks = await import("@/app/api/tasks/route");
    const made = await api<{ incident: { id: string } }>(incidents.POST, "/api/privacy/incidents", { json: { title: "Lost laptop", severity: "low", detected_at: "2026-03-01T10:00+0530" }, expect: 201 });
    const { id } = made.body.incident;
    await api(incident.PATCH, `/api/privacy/incidents/${id}`, { method: "PATCH", json: { contained_at: "2026-03-01T12:00Z" }, params: { id }, expect: 200 });
    const row = await sqlOne<{ detected_at: Date; contained_at: Date }>(`SELECT detected_at, contained_at FROM security_incidents WHERE id = $1`, [id]);
    expect(new Date(row!.detected_at).toISOString()).toBe("2026-03-01T04:30:00.000Z");
    expect(new Date(row!.contained_at).toISOString()).toBe("2026-03-01T12:00:00.000Z");
    await api(incidents.POST, "/api/privacy/incidents", { json: { title: "Lost laptop", severity: "low", detected_at: "2026-02-30T10:00Z" }, expect: 400 });
    await api(tasks.POST, "/api/tasks", { json: { title: "Call Ana", due_at: "2026-03-01T10:00Z" }, expect: 200 });
  });
});
