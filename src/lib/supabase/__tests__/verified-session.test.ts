import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ getSession: vi.fn(), getUser: vi.fn() }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], get: () => undefined, set: () => undefined }), headers: async () => new Headers() }));
vi.mock("@/lib/security/session-state", () => ({
  loadSessionState: async () => null,
  setTwoStepMirror: async () => undefined,
  sha256: (s: string) => s,
}));

import { getServerSession, getSessionGate } from "@/lib/supabase/server";

let n = 0;
const jwt = (sub: string, aal = "aal1") => `e30.${Buffer.from(JSON.stringify({ sub, aal, session_id: "s", jti: ++n })).toString("base64url")}.sig`;

describe("getServerSession", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
    auth.getUser.mockReset();
  });
  const cookie = (token: string, id: string) => auth.getSession.mockResolvedValue({ data: { session: { access_token: token, user: { id, user_metadata: { forged: true } } } } });

  it("refuses a made-up token whose cookie agrees with it", async () => {
    cookie(jwt("victim"), "victim");
    auth.getUser.mockResolvedValue({ data: { user: null }, error: new Error("invalid") });
    expect(await getServerSession()).toBeNull();
  });
  it("refuses when the auth server knows the token as someone else", async () => {
    cookie(jwt("victim"), "victim");
    auth.getUser.mockResolvedValue({ data: { user: { id: "attacker" } }, error: null });
    expect(await getServerSession()).toBeNull();
  });
  it("refuses a cookie that disagrees with its own token", async () => {
    cookie(jwt("attacker"), "victim");
    auth.getUser.mockResolvedValue({ data: { user: { id: "attacker" } }, error: null });
    expect(await getServerSession()).toBeNull();
  });
  it("returns the auth server's user, not the cookie's", async () => {
    cookie(jwt("me"), "me");
    auth.getUser.mockResolvedValue({ data: { user: { id: "me", email: "me@example.test" } }, error: null });
    expect((await getServerSession())?.user).toEqual({ id: "me", email: "me@example.test" });
    await getServerSession();
    expect(auth.getUser).toHaveBeenCalledTimes(1);
  });
  it("owes the second step when our records cannot be read and the account has a factor", async () => {
    cookie(jwt("me", "aal2"), "me");
    auth.getUser.mockResolvedValue({ data: { user: { id: "me", factors: [{ id: "f", status: "verified" }] } }, error: null });
    expect(await getSessionGate()).toBe("challenge");
  });
});
