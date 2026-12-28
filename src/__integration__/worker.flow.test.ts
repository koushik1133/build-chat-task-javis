/**
 * Background worker against a real database: turns and daily limits in the outbox, claims that keep a message, a post
 * or a daily automation from going out twice, and schedules caught up after a late tick.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanupDataIds, createTestOrg, describeDb, sql, sqlOne, type TestOrg } from "./setup";

const mail = vi.hoisted(() => ({ sent: [] as string[], onSend: null as null | (() => Promise<void>) }));
vi.mock("@/lib/email-sender", async (orig) => ({
  ...(await orig<typeof import("@/lib/email-sender")>()),
  sendEmailUnified: async (m: { to: string }) => {
    mail.sent.push(m.to);
    await mail.onSend?.();
    return { success: true, message: "ok" };
  },
}));
const social = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("@/lib/social/upload-post", async (orig) => ({
  ...(await orig<typeof import("@/lib/social/upload-post")>()),
  isPublishingConfigured: () => true,
  publishPost: async (o: { caption: string }) => {
    social.calls.push(o.caption);
    await new Promise((r) => setTimeout(r, 30));
    return { ok: true, postId: "net-1" };
  },
}));

import { drainOutbox, enqueueNotification } from "@/lib/notifications/outbox";
import { LOWEST_LIMIT, MAX_WAITING } from "@/lib/notifications/limits";
import { createAutomation, saveAutomation, setEnabled } from "@/lib/automations/store";
import { fireDueSchedules } from "@/lib/automations/triggers";
import { runAutomationTick } from "@/lib/automations/tick";
import { publishDuePosts } from "@/lib/social/publish-due";
import type { AutomationDefinition } from "@/lib/automations/types";

const soon = () => Date.now() + 20_000;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function rows(dataId: string, n: number, status: "queued" | "sent", to: string): Promise<void> {
  await sql(
    `INSERT INTO notification_outbox (id, user_id, channel, recipient, subject, body, status, attempts, scheduled_at, sent_at)
     SELECT $1 || i, $2, 'email', $3, 's', 'b', $4, 0, NOW() - INTERVAL '1 hour', CASE WHEN $4 = 'sent' THEN NOW() - INTERVAL '1 hour' END FROM generate_series(1, $5::int) i`,
    [`${randomUUID()}-`, dataId, to, status, n]
  );
}

describeDb("background worker", () => {
  let a: TestOrg;
  let b: TestOrg;

  beforeAll(async () => {
    a = await createTestOrg("worker-a");
    b = await createTestOrg("worker-b");
  });
  afterAll(async () => {
    await sql(`DELETE FROM social_posts WHERE user_id = ANY($1)`, [[a.dataId, b.dataId]]);
    await sql(`DELETE FROM user_integrations WHERE user_id = ANY($1)`, [[a.dataId, b.dataId]]);
    await cleanupDataIds([a.dataId, b.dataId]);
  });
  beforeEach(async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    mail.sent.length = 0;
    mail.onSend = null;
    social.calls.length = 0;
    // Rows other suites left behind would take turns in these drains.
    await sql(`UPDATE notification_outbox SET status = 'simulated' WHERE status = 'queued'`);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("sends codes and invites first, then one message per workspace in turn", async () => {
    await rows(a.dataId, 20, "queued", "bulk@shop-a.test-co.com");
    await enqueueNotification(b.dataId, { channel: "email", recipient: "receipt@shop-b.co", subject: "s", body: "b" });
    await enqueueNotification(a.dataId, { channel: "email", recipient: "invite@shop-a.co", subject: "s", body: "b", data: { kind: "team_invite" } });
    const r = await drainOutbox(3);
    expect(r.sent).toBe(3);
    expect(mail.sent[0]).toBe("invite@shop-a.co");
    expect(mail.sent).toContain("receipt@shop-b.co");
  });

  it("holds a workspace at its daily limit, says so once, and still sends its codes and everyone else's mail", async () => {
    await rows(a.dataId, LOWEST_LIMIT.email - 2, "sent", "old@shop-a.co");
    await sql(`UPDATE notification_outbox SET sent_at = NOW() - INTERVAL '2 days' WHERE user_id = $1 AND recipient <> 'old@shop-a.co'`, [a.dataId]);
    await rows(a.dataId, 30, "queued", "bulk@shop-a.co");
    await rows(b.dataId, 4, "queued", "normal@shop-b.co");
    await drainOutbox(200);
    expect(mail.sent.filter((t) => t === "bulk@shop-a.co")).toHaveLength(2);
    expect(mail.sent.filter((t) => t === "normal@shop-b.co")).toHaveLength(4);

    mail.sent.length = 0;
    await enqueueNotification(a.dataId, { channel: "email", recipient: "signer@client.co", subject: "s", body: "b", data: { kind: "dsr_otp" } });
    await drainOutbox(200);
    await drainOutbox(200);
    expect(mail.sent).toEqual(["signer@client.co"]);
    expect((await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM notification_outbox WHERE user_id = $1 AND status = 'queued'`, [a.dataId]))?.n).toBe("28");
    expect(await sql(`SELECT id FROM notification_outbox WHERE user_id = $1 AND subject = 'Daily limit for emails reached'`, [a.dataId])).toHaveLength(1);
  });

  it("refuses more once thousands are waiting, but never a code", async () => {
    await rows(a.dataId, MAX_WAITING, "queued", "flood@shop-a.co");
    const more = { channel: "email" as const, recipient: "x@y.co", subject: "s", body: "b" };
    await expect(enqueueNotification(a.dataId, more)).rejects.toThrow(/already waiting/);
    await expect(enqueueNotification(a.dataId, { ...more, data: { kind: "dsr_otp" } })).resolves.toBeTruthy();
    await expect(enqueueNotification(b.dataId, more)).resolves.toBeTruthy();
    // A campaign marks a refused contact as failed for good, so its messages wait instead.
    await expect(enqueueNotification(a.dataId, { ...more, data: { category: "marketing", campaign_id: "c1" } })).resolves.toBeTruthy();
    await sql(`DELETE FROM notification_outbox WHERE user_id = $1 AND recipient = 'flood@shop-a.co'`, [a.dataId]);
  });

  it("never sends a message twice, even when another worker starts while it is on its way", async () => {
    await rows(b.dataId, 1, "queued", "once@shop-b.co");
    let nested = false;
    mail.onSend = async () => {
      if (nested) return;
      nested = true;
      await drainOutbox(10);
    };
    await Promise.all([drainOutbox(10), drainOutbox(10)]);
    expect(mail.sent).toEqual(["once@shop-b.co"]);
  });

  it("publishes a due post once, leaves week-old ones, and gives up on an interrupted one", async () => {
    await sql(`INSERT INTO user_integrations (user_id, upload_post_profile) VALUES ($1, $2)`, [a.dataId, `brand-${a.dataId}`]);
    const post = (id: string, status: string, age: string, updated = "0 minutes") =>
      sql(`INSERT INTO social_posts (id, user_id, platform, caption, status, scheduled_at, updated_at) VALUES ($1, $2, 'x', $3, $4, NOW() - $5::interval, NOW() - $6::interval)`, [`${a.dataId}-${id}`, a.dataId, id, status, age, updated]);
    await post("due", "scheduled", "5 minutes");
    await post("old", "scheduled", "7 days");
    await post("stuck", "publishing", "1 hour", "1 hour");
    await sql(`INSERT INTO social_posts (id, user_id, platform, caption, status, scheduled_at) VALUES ($1, $2, 'x', 'no-profile', 'scheduled', NOW() - INTERVAL '5 minutes')`, [`${b.dataId}-np`, b.dataId]);
    await Promise.all([publishDuePosts(soon()), publishDuePosts(soon())]);
    expect(social.calls).toEqual(["due"]);
    const byId = Object.fromEntries((await sql<{ caption: string; status: string }>(`SELECT caption, status FROM social_posts WHERE user_id = ANY($1)`, [[a.dataId, b.dataId]])).map((r) => [r.caption, r.status]));
    expect(byId).toEqual({ due: "published", old: "scheduled", stuck: "failed", "no-profile": "scheduled" });
  });

  const def = (time: string, enabled = true): AutomationDefinition => ({
    name: "Morning note",
    description: null,
    trigger_type: "schedule",
    trigger_config: { schedule: { time, timezone: "UTC", days: "daily" } },
    conditions: null,
    steps: [{ id: "n", kind: "notify", config: { channel: "in_app", to: "{{org.id}}", subject: "hi", body: "hi" } }],
    autonomy: "auto",
    enabled,
  });
  const runsOf = async (id: string) => Number((await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM automation_runs WHERE automation_id = $1`, [id]))?.n);

  it("runs a daily schedule once after a late tick, and not at once when it is new, resumed or moved", async () => {
    // 00:00 has always passed by now, however late in the day this runs.
    const old = await createAutomation(a.dataId, def("00:00"));
    await sql(`UPDATE automations SET created_at = NOW() - INTERVAL '3 days', last_scheduled_date = $2 WHERE id::text = $1`, [old.id, day(-1)]);
    const fresh = await createAutomation(a.dataId, def("00:00"));
    const resumed = await createAutomation(a.dataId, def("00:00", false));
    const moved = await createAutomation(a.dataId, def("23:59"));
    await sql(`UPDATE automations SET created_at = NOW() - INTERVAL '3 days' WHERE id::text = ANY($1)`, [[resumed.id, moved.id]]);
    await setEnabled(a.dataId, resumed.id, true);
    await saveAutomation(a.dataId, moved.id, def("00:00"));

    await Promise.all([fireDueSchedules(), fireDueSchedules()]);
    await fireDueSchedules();
    expect(await runsOf(old.id)).toBe(1);
    // Within the first minute of the day "00:00" is simply now, so the others may run too.
    if (new Date().toISOString().slice(11, 16) > "00:01") {
      expect(await runsOf(fresh.id)).toBe(0);
      expect(await runsOf(resumed.id)).toBe(0);
      expect(await runsOf(moved.id)).toBe(0);
    }
  });

  it("renaming a schedule before its late tick does not lose the run", async () => {
    const row = await createAutomation(a.dataId, def("00:00"));
    await sql(`UPDATE automations SET created_at = NOW() - INTERVAL '3 days', last_scheduled_date = $2 WHERE id::text = $1`, [row.id, day(-1)]);
    await saveAutomation(a.dataId, row.id, { ...def("00:00"), name: "Renamed" });
    const tick = await runAutomationTick(soon());
    expect(tick.v2.schedules).toBeGreaterThanOrEqual(1);
    expect(await runsOf(row.id)).toBe(1);
  });

  it("runs older daily automations once too", async () => {
    const id = randomUUID();
    await sql(
      `INSERT INTO automations (id, user_id, name, trigger_event, action_type, action_config, schedule_time, schedule_timezone, schedule_days, status, last_scheduled_date, created_at)
       VALUES ($1, $2, 'Old daily', 'Scheduled (Daily)', 'Create Task', '{}', '00:00', 'UTC', 'daily', 'active', $3, NOW() - INTERVAL '3 days')`,
      [id, a.dataId, day(-1)]
    );
    const [one, two] = await Promise.all([runAutomationTick(soon()), runAutomationTick(soon())]);
    expect([...one.ran, ...two.ran].filter((r) => r.id === id)).toHaveLength(1);
    expect((await sqlOne<{ d: string }>(`SELECT last_scheduled_date AS d FROM automations WHERE id::text = $1`, [id]))?.d).toBe(day(0));
  });
});
