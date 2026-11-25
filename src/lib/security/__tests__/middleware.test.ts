import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({ user: null as unknown, token: null as string | null }));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: h.user } }), getSession: async () => ({ data: { session: h.token ? { access_token: h.token } : null } }) } }),
}));

import { updateSession } from "@/lib/supabase/middleware";
import { config } from "@/middleware";

const jwt = (p: object) => `e30.${Buffer.from(JSON.stringify(p)).toString("base64url")}.s`;
const go = (path: string, cookie?: string) => updateSession(new NextRequest(`http://localhost:3001${path}`, { headers: cookie ? { cookie } : {} }));
const FACTOR = { id: "u", factors: [{ status: "verified" }] };

beforeEach(() => {
  h.user = null;
  h.token = null;
});

describe("middleware and two step", () => {
  it("sends a session that owes its second step to the challenge, from pages and from /login", async () => {
    h.user = FACTOR;
    h.token = jwt({ sub: "u", aal: "aal1" });
    expect((await go("/crm?a=1")).headers.get("location")).toContain("/auth/two-step?next=%2Fcrm%3Fa%3D1");
    expect((await go("/login?next=/invite/x")).headers.get("location")).toContain("/auth/two-step?next=%2Finvite%2Fx");
    expect((await go("/auth/two-step")).headers.get("location")).toBeNull();
    expect((await go("/events/")).headers.get("location")).toContain("/auth/two-step");
  });
  it("does not trust a token that belongs to someone else", async () => {
    h.user = FACTOR;
    h.token = jwt({ sub: "other", aal: "aal2" });
    expect((await go("/crm")).headers.get("location")).toContain("/auth/two-step");
  });
  it("lets a second level session and accounts without a factor through", async () => {
    h.user = FACTOR;
    h.token = jwt({ sub: "u", aal: "aal2" });
    expect((await go("/crm")).headers.get("location")).toBeNull();
    h.user = { id: "u" };
    h.token = jwt({ sub: "u", aal: "aal1" });
    expect((await go("/crm")).headers.get("location")).toBeNull();
  });
  it("gives a signed-in browser one httpOnly device id and leaves visitors alone", async () => {
    h.user = { id: "u" };
    const set = (await go("/crm")).headers.getSetCookie().find((c) => c.startsWith("kh_device="));
    expect(set).toMatch(/kh_device=[a-f0-9]{32};.*HttpOnly/i);
    expect((await go("/crm", `kh_device=${"a".repeat(32)}`)).headers.getSetCookie().some((c) => c.startsWith("kh_device="))).toBe(false);
    h.user = null;
    expect((await go("/pricing")).headers.getSetCookie()).toHaveLength(0);
  });
  it("runs on every page path, even one that ends like an image", () => {
    const re = new RegExp(`^${config.matcher[0]}$`);
    for (const p of ["/crm/x.png", "/settings/a.svg", "/api/files/x.jpg", "/home"]) expect(re.test(p), p).toBe(true);
    for (const p of ["/icon.svg", "/brand/logo.png", "/icons/a.png", "/_next/static/x.js", "/api/health"]) expect(re.test(p), p).toBe(false);
  });
});
