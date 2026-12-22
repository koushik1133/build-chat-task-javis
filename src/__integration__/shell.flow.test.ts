/**
 * The two combined shell endpoints against a real database: what they list belongs to the caller's workspace and the
 * caller, a role that may not see something gets none of it, and nobody signed out gets anything.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, type TestOrg } from "./setup";
import type { ShellBootstrap, ShellFeed } from "@/lib/nav/shell-types";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

describeDb("app shell endpoints", () => {
  let org: TestOrg;
  let other: TestOrg;

  async function seed(o: TestOrg, label: string) {
    await sql(`INSERT INTO chats (user_id, title) VALUES ($1, $2)`, [o.dataId, `${label} chat`]);
    await sql(`INSERT INTO favorites (id, user_id, member_user_id, kind, label, href, sort) VALUES ($1, $2, $3, 'page', $4, '/crm', 0)`, [randomUUID(), o.dataId, o.userId, `${label} pin`]);
    await sql(`INSERT INTO notifications (user_id, title) VALUES ($1, $2)`, [o.userId, `${label} personal`]);
    await sql(
      `INSERT INTO notification_outbox (id, user_id, channel, recipient, subject, status, sent_at) VALUES ($1, $2, 'in_app', 'x', $3, 'sent', NOW())`,
      [randomUUID(), o.dataId, `${label} workspace`]
    );
    await sql(
      `INSERT INTO approvals (id, user_id, run_id, agent_id, tool_name, input, preview, status, expires_at) VALUES ($1, $2, $3, $4, 't', '{}', 'p', 'pending', NOW() + INTERVAL '1 day')`,
      [randomUUID(), o.dataId, randomUUID(), randomUUID()]
    );
  }

  beforeAll(async () => {
    org = await createTestOrg("shell");
    other = await createTestOrg("shell-other");
    await seed(org, "mine");
    await seed(other, "theirs");
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId, other.dataId]);
  });

  const bootstrap = async () => (await api<ShellBootstrap>((await import("@/app/api/nav/bootstrap/route")).GET, "/api/nav/bootstrap", { expect: 200 })).body;
  const feed = async () => (await api<ShellFeed>((await import("@/app/api/notifications/feed/route")).GET, "/api/notifications/feed", { expect: 200 })).body;

  it("lists the caller's own workspace and nothing of another", async () => {
    setScope(org);
    const body = await bootstrap();
    expect(body.chats.map((c) => c.title)).toEqual(["mine chat"]);
    expect(body.favorites.map((f) => f.label)).toEqual(["mine pin"]);
    expect(body.orgs.map((o) => o.id)).toEqual([org.orgId]);
    expect(body.feed.notifications.map((n) => n.title).sort()).toEqual(["mine personal", "mine workspace"]);
    expect([body.feed.unread, body.feed.approvals]).toEqual([2, 1]);
    expect(JSON.stringify(body)).not.toContain("theirs");
  });

  it("gives a role that may not see chats or approvals neither", async () => {
    setScope(org, { role: "viewer", userId: `member-${randomUUID()}`, can: (area) => area !== "knowledge" && area !== "agents" });
    const body = await bootstrap();
    expect([body.chats, body.feed.approvals, body.favorites]).toEqual([[], null, []]);
    // The workspace's in-app messages are every member's; the owner's personal ones are not.
    expect(body.feed.notifications.map((n) => n.title)).toEqual(["mine workspace"]);
    setScope(org);
  });

  it("drops an in-app message from the next read once it is marked", async () => {
    setScope(org);
    const { PATCH } = await import("@/app/api/notifications/outbox/route");
    const id = (await feed()).notifications.find((n) => n.source === "outbox")!.id;
    await api(PATCH, "/api/notifications/outbox", { method: "PATCH", json: { ids: [id], read: true }, expect: 200 });
    const after = await feed();
    expect([after.notifications.map((n) => n.title), after.unread]).toEqual([["mine personal"], 1]);
  });

  it("gives a signed out caller nothing", async () => {
    setScope(null);
    await api((await import("@/app/api/nav/bootstrap/route")).GET, "/api/nav/bootstrap", { expect: 401 });
    await api((await import("@/app/api/notifications/feed/route")).GET, "/api/notifications/feed", { expect: 401 });
  });
});
