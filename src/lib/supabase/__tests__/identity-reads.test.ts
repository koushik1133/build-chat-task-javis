/**
 * requireUser() asks the auth server and reads our records on every call, so sign-out and revocation apply to the very
 * next request. A page render asks several times and reads them once.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ getSession: vi.fn(), getUser: vi.fn(), state: vi.fn(), render: new Map<unknown, unknown>() }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getSession: h.getSession, getUser: h.getUser } }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], get: () => undefined, set: () => undefined }), headers: async () => new Headers() }));
vi.mock("@/lib/security/session-state", () => ({ loadSessionState: h.state, setTwoStepMirror: async () => undefined, sha256: (s: string) => s }));
vi.mock("@/lib/security/devices", () => ({ DEVICE_COOKIE: "kh_device", noteSession: async () => undefined }));
// Stands in for React.cache during one render; clearing `h.render` starts the next one.
vi.mock("@/lib/request-cache", () => ({
  requestMemo: <F extends (...a: unknown[]) => unknown>(fn: F) => ((...a: unknown[]) => {
    if (!h.render.has(fn)) h.render.set(fn, fn(...a));
    return h.render.get(fn);
  }) as F,
}));

import { getServerSession, getSessionGate, requireUser } from "@/lib/supabase/server";

const token = `e30.${Buffer.from(JSON.stringify({ sub: "me", aal: "aal1", session_id: "s1" })).toString("base64url")}.sig`;
const STATE = { twoStepEnabled: false, known: true, revoked: false, lastSeenAt: Date.now(), recoveryUntil: null, stepUpUntil: null, secondFactorAt: null, factorIds: [], signedOutBefore: null, signedOutExcept: null };

beforeEach(() => {
  h.render.clear();
  h.getSession.mockReset().mockResolvedValue({ data: { session: { access_token: token, user: { id: "me" } } } });
  h.getUser.mockReset().mockResolvedValue({ data: { user: { id: "me" } } });
  h.state.mockReset().mockResolvedValue(STATE);
});

describe("identity reads", () => {
  it("asks the auth server and our records on every API request", async () => {
    await requireUser();
    await requireUser();
    expect(h.getUser).toHaveBeenCalledTimes(2);
    expect(h.state).toHaveBeenCalledTimes(2);
  });

  it("refuses the request right after the auth server signs the session out, even with a remembered token", async () => {
    await requireUser();
    expect(await getServerSession()).not.toBeNull(); // the token is now remembered for pages
    h.getUser.mockResolvedValue({ data: { user: null } });
    await expect(requireUser()).rejects.toThrow("UNAUTHORIZED");
  });

  it("refuses the request right after this app revokes the session", async () => {
    await requireUser();
    h.state.mockResolvedValue({ ...STATE, revoked: true });
    await expect(requireUser()).rejects.toThrow("UNAUTHORIZED");
    expect(await getSessionGate()).toBe("revoked");
  });

  it("reads once per page render, and again on the next one", async () => {
    await getServerSession();
    await getServerSession();
    expect(await getSessionGate()).toBe("ok");
    expect(h.state).toHaveBeenCalledTimes(1);
    h.render.clear();
    h.state.mockResolvedValue({ ...STATE, revoked: true });
    expect(await getServerSession()).toBeNull();
    expect(h.state).toHaveBeenCalledTimes(2);
  });
});
