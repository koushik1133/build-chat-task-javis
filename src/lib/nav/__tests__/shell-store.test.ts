/**
 * How many requests the app shell makes, and when. The browser is a fake `window`, `document` and `fetch`; the store is
 * the real one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Store = typeof import("@/lib/nav/shell-store");
let store: Store;
let calls: string[];
let win: EventTarget;
let doc: EventTarget & { visibilityState: string };
/** Replace to answer a URL differently; a returned promise holds the answer back. */
let answer: (url: string) => unknown;

const feed = (ids: string[], unread = ids.length) => ({ notifications: ids.map((id) => ({ id, title: id, body: null, read: false, created_at: "2026-01-01" })), unread, approvals: 2 });
const boot = (chats: string[] = ["c1"], ids: string[] = ["n1"]) => ({
  menu: { can: { crm: true }, businessType: null },
  orgs: [{ id: "o1", name: "One", slug: "one", role: "owner" }, { id: "o2", name: "Two", slug: "two", role: "member" }],
  activeOrgId: "o1",
  favorites: [{ id: "f1", label: "CRM", href: "/crm" }],
  chats: chats.map((id) => ({ id, title: id, updated_at: "2026-01-01" })),
  feed: feed(ids),
});
const defaults = (url: string): unknown => (url === "/api/nav/bootstrap" ? boot() : url === "/api/notifications/feed" ? feed(["n1"]) : {});

/** Let answers land without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);
const count = (url: string) => calls.filter((c) => c === url).length;

beforeEach(async () => {
  vi.useFakeTimers();
  calls = [];
  answer = defaults;
  win = new EventTarget();
  doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(url);
    const body = await answer(url);
    const status = typeof body === "number" ? body : 200;
    return { ok: status === 200, status, json: async () => body };
  });
  vi.resetModules();
  store = await import("@/lib/nav/shell-store");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a page load", () => {
  it("is one request for the menu, workspaces, pins, chats and bell together", async () => {
    // As React runs it: the bell (a child) subscribes before the shell starts the load.
    store.startFeedPolling();
    void store.startShell("u1", "w1");
    await settle();
    expect(calls).toEqual(["/api/nav/bootstrap"]);
    const s = store.getShell();
    expect([s.menu?.can.crm, s.orgs.length, s.favorites.length, s.chats.length, s.feed?.unread, s.feed?.approvals]).toEqual([true, 2, 1, 1, 1, 2]);
  });

  it("is not repeated by moving between pages", async () => {
    await store.startShell("u1", "w1");
    for (let i = 0; i < 5; i++) await store.startShell("u1", "w1");
    expect(calls).toEqual(["/api/nav/bootstrap"]);
  });

  it("is tried again after a failure", async () => {
    answer = () => 500;
    await store.startShell("u1", "w1");
    answer = defaults;
    await store.startShell("u1", "w1");
    expect(count("/api/nav/bootstrap")).toBe(2);
    expect(store.getShell().menu).not.toBeNull();
  });
});

describe("notification polling", () => {
  it("asks once a minute, with one timer however many bells are mounted", async () => {
    const stops = [store.startFeedPolling(), store.startFeedPolling()];
    await store.startShell("u1", "w1");
    await settle();
    calls = [];
    await vi.advanceTimersByTimeAsync(59_000);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toEqual(["/api/notifications/feed"]);
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(count("/api/notifications/feed")).toBe(10);
    stops.forEach((stop) => stop());
    calls = [];
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(calls).toEqual([]);
  });

  it("asks nothing while the tab is hidden, and once when it comes back", async () => {
    store.startFeedPolling();
    await store.startShell("u1", "w1");
    calls = [];
    doc.visibilityState = "hidden";
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(calls).toEqual([]);
    doc.visibilityState = "visible";
    // Browsers fire both when a tab comes back.
    doc.dispatchEvent(new Event("visibilitychange"));
    win.dispatchEvent(new Event("focus"));
    await settle();
    expect(calls).toEqual(["/api/notifications/feed"]);
  });

  it("keeps the list through a passing failure and drops it when the session is refused", async () => {
    await store.startShell("u1", "w1");
    answer = () => 503;
    await store.refreshFeed(true);
    expect(store.getShell().feed?.notifications).toHaveLength(1);
    answer = () => 401;
    await store.refreshFeed(true);
    expect(store.getShell().feed).toBeNull();
  });

  it("does not let an answer asked for before a change undo it", async () => {
    await store.startShell("u1", "w1");
    let release: (v: unknown) => void = () => undefined;
    answer = () => new Promise((r) => (release = r));
    const pending = store.refreshFeed();
    store.mutateFeed((f) => ({ ...f, unread: 0 }));
    release(feed(["n1"], 1));
    await pending;
    expect(store.getShell().feed?.unread).toBe(0);
  });
});

describe("opening the bell", () => {
  const withInApp = () => ({ notifications: [{ id: "a1", title: "In app", body: null, read: false, created_at: "2026-01-02", source: "outbox" }, ...feed(["n1"]).notifications], unread: 2, approvals: 2 });

  it("reads the feed afresh, marks the in-app rows read and leaves them on screen", async () => {
    await store.startShell("u1", "w1");
    calls = [];
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (init?.body) sent.push(init.body);
      return { ok: true, status: 200, json: async () => withInApp() };
    });
    await store.openFeedPanel();
    // No second read after marking: the server would no longer list the row being looked at.
    expect(calls).toEqual(["GET /api/notifications/feed", "PATCH /api/notifications/outbox"]);
    expect(sent.map((b) => JSON.parse(b))).toEqual([{ ids: ["a1"], read: true }]);
    const now = store.getShell().feed;
    expect([now?.notifications.map((n) => [n.id, n.read]), now?.unread]).toEqual([[["a1", true], ["n1", false]], 1]);
  });

  it("changes nothing on the server when there is nothing in-app to mark", async () => {
    await store.startShell("u1", "w1");
    calls = [];
    await store.openFeedPanel();
    expect(calls).toEqual(["/api/notifications/feed"]);
  });
});

describe("the pop-up for new notifications", () => {
  it("announces only what arrived since the last look, and nothing after the feed was cleared", () => {
    const first = store.arrivals(null, feed(["n1"]));
    expect(first.fresh).toEqual([]);
    const second = store.arrivals(first.seen, feed(["n2", "n1"]));
    expect(second.fresh.map((n) => n.id)).toEqual(["n2"]);
    // Another workspace: the store clears the feed, then loads that workspace's rows.
    const cleared = store.arrivals(second.seen, null);
    expect(store.arrivals(cleared.seen, feed(["other"])).fresh).toEqual([]);
  });
});

describe("changing workspace or person", () => {
  it("reloads once, keeps the switcher for the same person and drops the old workspace's data", async () => {
    await store.startShell("u1", "w1");
    let release: (v: unknown) => void = () => undefined;
    answer = () => new Promise((r) => (release = r));
    void store.startShell("u1", "w2");
    const s = store.getShell();
    expect([s.orgs.length, s.chats, s.favorites, s.feed, s.menu]).toEqual([2, [], [], null, null]);
    release(boot(["other"]));
    await settle();
    expect(store.getShell().chats.map((c) => c.id)).toEqual(["other"]);
    expect(count("/api/nav/bootstrap")).toBe(2);
  });

  it("shows another person nothing of the last one, even if the old answer arrives late", async () => {
    const releases: Array<(v: unknown) => void> = [];
    answer = () => new Promise((r) => releases.push(r));
    void store.startShell("u1", "w1");
    void store.startShell("u2", "w2");
    expect(store.getShell().orgs).toEqual([]);
    releases[1](boot(["theirs"]));
    await settle();
    releases[0](boot(["mine"]));
    await settle();
    expect(store.getShell().chats.map((c) => c.id)).toEqual(["theirs"]);
  });
});

describe("re-reading one list", () => {
  it("reads only what changed", async () => {
    await store.startShell("u1", "w1");
    calls = [];
    answer = (url) => (url === "/api/favorites" ? { favorites: [] } : url === "/api/chats" ? { chats: [] } : { can: {}, businessType: "retail" });
    await store.refreshFavorites();
    await store.refreshChats();
    await store.refreshMenu();
    expect(calls).toEqual(["/api/favorites", "/api/chats", "/api/nav/menu"]);
    expect([store.getShell().favorites, store.getShell().chats, store.getShell().menu?.businessType]).toEqual([[], [], "retail"]);
  });

  it("re-reads chats only for a chat the list has not heard of", () => {
    const s = { chats: [{ id: "c1", title: "", updated_at: "" }], chatsLoaded: true };
    expect(["/crm", "/chat", "/chat/c1", "/chat-lab/x"].map((p) => store.chatMissing(p, s))).toEqual([false, false, false, false]);
    expect(store.chatMissing("/chat/new", s)).toBe(true);
    expect(store.chatMissing("/chat/new", { ...s, chatsLoaded: false })).toBe(false);
  });
});

describe("leaving the signed-in screens", () => {
  it("keeps nothing for whoever signs in next, and drops answers still on the way", async () => {
    await store.startShell("u1", "w1");
    let release: (v: unknown) => void = () => {};
    answer = () => new Promise((done) => (release = done));
    const late = store.refreshChats();
    store.forgetShell();
    expect(store.getShell()).toEqual(store.EMPTY_SHELL);
    release({ chats: [{ id: "c9", title: "private", updated_at: "2026-01-01" }] });
    await late;
    expect(store.getShell()).toEqual(store.EMPTY_SHELL);

    answer = () => boot(["c2"]);
    await store.startShell("u2", "w2");
    expect(store.getShell().chats.map((c) => c.id)).toEqual(["c2"]);
  });
});

describe("when access is taken away", () => {
  const stamped = (access: string) => ({ ...feed(["n1"]), access });
  let reloads: number;
  beforeEach(() => {
    reloads = 0;
    Object.assign(win, { location: { reload: () => { reloads += 1; } } });
    answer = (url) => (url === "/api/nav/bootstrap" ? { ...boot(), feed: stamped("w1:member:22") } : stamped("w1:member:22"));
  });

  it("keeps everything while the access stays the same", async () => {
    await store.startShell("u1", "w1");
    await store.refreshFeed(true);
    expect([reloads, store.getShell().chats.length, store.getShell().menu?.can.crm]).toEqual([0, 1, true]);
  });

  it("drops the menu and chat titles and loads the page again after a removal or a role change", async () => {
    await store.startShell("u1", "w1");
    answer = () => stamped("u1:owner:22");
    await store.refreshFeed(true);
    expect([reloads, store.getShell().chats, store.getShell().menu, store.getShell().favorites, store.getShell().feed]).toEqual([1, [], null, [], null]);
  });

  it("loads the page again when the sign-in has ended, so the server can send the person to sign in", async () => {
    await store.startShell("u1", "w1");
    answer = () => 401;
    await store.refreshFeed(true);
    expect([reloads, store.getShell().chats]).toEqual([1, []]);
  });

  it("does not loop when the sign-in was never confirmed on this page", async () => {
    answer = () => 401;
    await store.startShell("u1", "w1");
    await store.refreshFeed(true);
    expect(reloads).toBe(0);
  });
});
