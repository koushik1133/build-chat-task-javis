/**
 * How often the middleware asks the auth server, with the real Supabase SSR client and only `fetch` faked: not at all
 * for an API call with a live token (the handler asks), once for a page, and the cookie is still refreshed for both.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";

const calls: string[] = [];
let signedOutAtAuthServer = false;
const now = () => Math.floor(Date.now() / 1000);
const jwt = (exp: number, n: string) => `e30.${Buffer.from(JSON.stringify({ sub: "u", aal: "aal1", session_id: "s", exp, n })).toString("base64url")}.sig`;
const USER = { id: "u", aud: "authenticated", email: "u@example.test" };
const session = (expiresAt: number, n: string) => ({ access_token: jwt(expiresAt, n), refresh_token: `r-${n}`, expires_at: expiresAt, expires_in: 3600, token_type: "bearer", user: USER });
const cookie = (expiresAt: number) => `sb-abcd-auth-token=base64-${Buffer.from(JSON.stringify(session(expiresAt, "old"))).toString("base64url")}`;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeAll(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://abcd.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    calls.push(url.pathname);
    if (url.pathname === "/auth/v1/token") return json(session(now() + 3600, "new"));
    if (url.pathname === "/auth/v1/user") return signedOutAtAuthServer ? json({ code: "session_not_found", error_code: "session_not_found", msg: "gone" }, 403) : json(USER);
    return json({}, 404);
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
beforeEach(() => {
  calls.length = 0;
  signedOutAtAuthServer = false;
});

const go = (path: string, cookies?: string, headers: Record<string, string> = {}) =>
  updateSession(new NextRequest(`http://localhost:3001${path}`, { headers: { ...headers, ...(cookies ? { cookie: cookies } : {}) } }));

describe("middleware and the auth server", () => {
  it("does not ask for an API call with a live token, and still marks the device", async () => {
    const res = await go("/api/contacts", cookie(now() + 3600));
    expect(calls).toEqual([]);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.getSetCookie().some((c) => c.startsWith("kh_device="))).toBe(true);
    expect(res.headers.get("x-request-id")).toBeTruthy();
  });

  it("never asks for an API call without a session, and hands out nothing", async () => {
    const res = await go("/api/contacts");
    expect(calls).toEqual([]);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.getSetCookie()).toHaveLength(0);
  });

  it("refreshes an expired token on an API call, for the handler and for the browser", async () => {
    const res = await go("/api/contacts", cookie(now() - 10));
    expect(calls).toEqual(["/auth/v1/token"]);
    const set = res.headers.getSetCookie().find((c) => c.startsWith("sb-abcd-auth-token="));
    expect(set).toBeTruthy();
    // The handler behind the middleware reads the new cookie, not the expired one.
    const forwarded = res.headers.get("x-middleware-request-cookie") ?? "";
    const value = decodeURIComponent(/sb-abcd-auth-token=([^;]+)/.exec(forwarded)?.[1] ?? "");
    expect(JSON.parse(Buffer.from(value.replace(/^base64-/, ""), "base64url").toString()).refresh_token).toBe("r-new");
  });

  it("asks once for a page, and sends a signed-out session to sign in", async () => {
    expect((await go("/crm", cookie(now() + 3600))).headers.get("location")).toBeNull();
    expect(calls).toEqual(["/auth/v1/user"]);
    signedOutAtAuthServer = true;
    expect((await go("/crm", cookie(now() + 3600))).headers.get("location")).toContain("/login?next=%2Fcrm");
  });

  it("does not let a request header switch the page check off", async () => {
    signedOutAtAuthServer = true;
    const res = await go("/crm", cookie(now() + 3600), { "next-router-prefetch": "1", rsc: "1", purpose: "prefetch" });
    expect(res.headers.get("location")).toContain("/login");
  });
});
