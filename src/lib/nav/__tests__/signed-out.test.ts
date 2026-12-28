/** A refused request makes the shell check the sign-in at once. The store is faked; the watcher is the real one. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refreshFeed = vi.fn<(force?: boolean) => Promise<void>>(async () => undefined);
vi.mock("@/lib/nav/shell-store", () => ({ refreshFeed: (force?: boolean) => refreshFeed(force) }));

import { watchForSignOut } from "@/lib/nav/signed-out";

let status = 401;
let win: { fetch: typeof fetch; location: { href: string; origin: string } };
let plain: typeof fetch;

beforeEach(() => {
  status = 401;
  plain = (async () => ({ status })) as unknown as typeof fetch;
  win = { fetch: plain, location: { href: "https://app.example/crm", origin: "https://app.example" } };
  vi.stubGlobal("window", win);
  refreshFeed.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("watching for a sign-in that has ended", () => {
  it("checks at once when any of the app's own requests is refused, once however many fail together", async () => {
    watchForSignOut();
    await Promise.all([win.fetch("/api/crm/contacts"), win.fetch("/api/tasks"), win.fetch("https://app.example/api/me")]);
    expect(refreshFeed).toHaveBeenCalledTimes(1);
    expect(refreshFeed).toHaveBeenCalledWith(true);
    await settle();
    await win.fetch("/api/tasks");
    expect(refreshFeed).toHaveBeenCalledTimes(2);
  });

  it("leaves alone answers that are not a refusal, other sites and the shell's own questions", async () => {
    watchForSignOut();
    await win.fetch("https://elsewhere.example/api/thing");
    await win.fetch("/api/notifications/feed");
    await win.fetch("/api/nav/bootstrap");
    status = 403;
    await win.fetch("/api/tasks");
    status = 200;
    await win.fetch("/api/tasks");
    expect(refreshFeed).not.toHaveBeenCalled();
  });

  it("hands fetch back when the shell goes", () => {
    const stop = watchForSignOut();
    expect(win.fetch).not.toBe(plain);
    stop();
    expect(win.fetch).toBe(plain);
  });
});
