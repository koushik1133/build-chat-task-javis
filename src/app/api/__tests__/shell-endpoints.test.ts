/**
 * The two combined shell endpoints: the caller is identified once, a signed out caller gets nothing, and combining
 * requests shows nobody anything their role could not already open. Supabase and the database are mocked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requireUser: vi.fn(), query: vi.fn(), queryOne: vi.fn(), cookie: vi.fn() }));

vi.mock("@/lib/supabase/server", () => ({ requireUser: mocks.requireUser, createClient: vi.fn(), createAdminClient: vi.fn(), getServerSession: vi.fn() }));
vi.mock("@/lib/dsql", () => ({ query: mocks.query, queryOne: mocks.queryOne, transaction: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: mocks.cookie, getAll: () => [], set: vi.fn() }), headers: async () => new Headers() }));

import { GET as bootstrap } from "@/app/api/nav/bootstrap/route";
import { GET as feed } from "@/app/api/notifications/feed/route";

const USER = { id: "u1", email: "a@b.c" };
const ORG = { id: "org-p", name: "p", slug: "p", owner_user_id: USER.id, settings: null };
const OTHER = { id: "org-o", name: "o", slug: "o", owner_user_id: "owner-2", settings: null };

let membership: (typeof OTHER & { role: string }) | null;
let hidden: string[];
const ran = (fragment: string) => [...mocks.query.mock.calls, ...mocks.queryOne.mock.calls].filter(([sql]) => String(sql).includes(fragment));

beforeEach(() => {
  membership = null;
  hidden = [];
  mocks.requireUser.mockReset().mockResolvedValue({ user: USER, supabase: {} });
  mocks.cookie.mockReset().mockReturnValue(undefined);
  mocks.queryOne.mockReset().mockImplementation(async (sql: string) => {
    if (sql.includes("WHERE o.owner_user_id = $1")) return ORG;
    if (sql.includes("m.org_id = $2")) return membership;
    if (sql.includes("FROM notifications")) return { count: "1" };
    if (sql.includes("FROM notification_outbox")) return { count: "1" };
    if (sql.includes("FROM approvals")) return { n: "3" };
    return null;
  });
  mocks.query.mockReset().mockImplementation(async (sql: string) => {
    if (sql.includes("role_area_overrides")) return hidden.map((area) => ({ area, can_view: false, can_edit: false }));
    if (sql.includes("FROM chats")) return [{ id: "c1", title: "Chat", updated_at: "2026-01-01" }];
    if (sql.includes("FROM notifications")) return [{ id: "n1", title: "Mine", body: null, read: false, created_at: "2026-01-01T00:00:00Z" }];
    if (sql.includes("FROM notification_outbox")) return [{ id: "o1", subject: "Workspace", body: null, created_at: "2026-01-02T00:00:00Z", data: null }];
    return [];
  });
});

describe.each([["GET /api/nav/bootstrap", bootstrap], ["GET /api/notifications/feed", feed]])("%s", (_name, GET) => {
  it("identifies the caller once", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.requireUser).toHaveBeenCalledTimes(1);
  });

  it("gives a signed out or revoked session nothing and reads nothing", async () => {
    mocks.requireUser.mockRejectedValue(new Error("UNAUTHORIZED"));
    const res = await GET();
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: "unauthorized" });
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.queryOne).not.toHaveBeenCalled();
  });
});

it("merges both kinds of notification, newest first, with both counts", async () => {
  const body = await (await feed()).json();
  expect(body.notifications.map((n: { id: string; source?: string }) => [n.id, n.source ?? "personal"])).toEqual([["o1", "outbox"], ["n1", "personal"]]);
  expect([body.unread, body.approvals]).toEqual([2, 3]);
});

it("leaves out chats and approvals for a role that may not see them", async () => {
  membership = { ...OTHER, role: "member" };
  hidden = ["knowledge", "agents"];
  mocks.cookie.mockImplementation((name: string) => (name === "kh_org" ? { name, value: OTHER.id } : undefined));
  const body = await (await bootstrap()).json();
  expect([body.activeOrgId, body.menu.can.knowledge, body.menu.can.agents]).toEqual([OTHER.id, false, false]);
  expect([body.chats, body.feed.approvals]).toEqual([[], null]);
  expect(ran("FROM chats")).toEqual([]);
  expect(ran("approvals")).toEqual([]);
  // The workspace's messages are read under its owner, the person's own under the person.
  expect(ran("FROM notification_outbox").map(([, p]) => p)).toEqual([["owner-2", 30], ["owner-2"]].map((p) => expect.arrayContaining([p[0]])));
  expect(ran("FROM notifications").map(([, p]) => p)).toEqual([[USER.id], [USER.id]]);
});

it("reads each list once per page load", async () => {
  await bootstrap();
  for (const table of ["FROM chats", "FROM favorites", "FROM memberships m JOIN"]) expect(ran(table)).toHaveLength(1);
  expect(ran("FROM notification_outbox")).toHaveLength(2);
  expect(ran("FROM notifications")).toHaveLength(2);
});
