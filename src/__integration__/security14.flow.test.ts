/**
 * Account security against real tables: only Supabase itself and the request's cookies are simulated.
 * Two step sign in, recovery codes, org policy, step up, devices, sign out, admin reset and ownership transfer.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

interface FakeFactor { id: string; status: "verified" | "unverified"; friendly_name: string; created_at: string }
interface FakeUser { id: string; email: string; password: string; factors: FakeFactor[] }
interface FakeToken { user: string; session: string; aal: "aal1" | "aal2"; authAt: number; totpAt: number | null; sso?: boolean; cookieUserId?: string }

const h = vi.hoisted(() => ({
  users: new Map<string, unknown>(),
  token: null as unknown,
  cookies: new Map<string, string>(),
  headers: {} as Record<string, string>,
  adminDeletes: [] as string[],
  signOuts: [] as string[],
  forged: false,
}));
const users = h.users as Map<string, FakeUser>;
const token = () => h.token as FakeToken | null;
const GOOD = "123456";

function accessToken(t: FakeToken): string {
  const amr = [{ method: t.sso ? "sso/saml" : "password", timestamp: Math.floor(t.authAt / 1000) }, ...(t.totpAt ? [{ method: "totp", timestamp: Math.floor(t.totpAt / 1000) }] : [])];
  const p = { sub: t.user, email: users.get(t.user)?.email, session_id: t.session, aal: t.aal, amr };
  return `e30.${Buffer.from(JSON.stringify(p)).toString("base64url")}.sig`;
}

function fakeAuth() {
  const me = () => (token() ? users.get(token()!.user) : undefined);
  return {
    getUser: async (jwt?: string) => h.forged && jwt ? { data: { user: null } } : ({ data: { user: me() ? { id: me()!.id, email: me()!.email, factors: me()!.factors } : null } }),
    getSession: async () => ({ data: { session: token() ? { access_token: accessToken(token()!), user: { id: token()!.cookieUserId ?? token()!.user, email: "cookie@evil.test" } } : null } }),
    signOut: async (o: { scope: string }) => (h.signOuts.push(o.scope), { error: null }),
    signInWithPassword: async ({ email, password }: { email: string; password: string }) => {
      const u = [...users.values()].find((x) => x.email === email && x.password === password);
      return u ? { data: { user: { id: u.id } }, error: null } : { data: { user: null }, error: { message: "bad" } };
    },
    mfa: {
      listFactors: async () => ({ data: { all: me()!.factors, totp: me()!.factors.filter((f) => f.status === "verified") }, error: null }),
      enroll: async () => {
        const f: FakeFactor = { id: randomUUID(), status: "unverified", friendly_name: "x", created_at: new Date().toISOString() };
        me()!.factors.push(f);
        return { data: { id: f.id, type: "totp", totp: { qr_code: "data:image/svg+xml;utf-8,x", secret: "SECRETKEY", uri: "otpauth://x" } }, error: null };
      },
      challengeAndVerify: async ({ factorId, code }: { factorId: string; code: string }) => {
        const f = me()!.factors.find((x) => x.id === factorId);
        if (!f || code !== GOOD) return { error: { message: "invalid" } };
        f.status = "verified";
        Object.assign(token()!, { aal: "aal2", totpAt: Date.now() });
        return { error: null };
      },
      unenroll: async ({ factorId }: { factorId: string }) => {
        me()!.factors = me()!.factors.filter((f) => f.id !== factorId);
        return { error: null };
      },
    },
    admin: {
      mfa: {
        listFactors: async ({ userId }: { userId: string }) => ({ data: { factors: users.get(userId)!.factors }, error: null }),
        deleteFactor: async ({ id, userId }: { id: string; userId: string }) => {
          h.adminDeletes.push(id);
          users.get(userId)!.factors = users.get(userId)!.factors.filter((f) => f.id !== id);
          return { error: null };
        },
      },
    },
  };
}

vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: fakeAuth() }) }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ auth: fakeAuth() }) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (n: string) => (h.cookies.has(n) ? { name: n, value: h.cookies.get(n) } : undefined), getAll: () => [], set: () => undefined }),
  headers: async () => new Headers(h.headers),
}));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT ${u}`); } }));

import { describeDb, api, req, createTestOrg, cleanupDataIds, type TestOrg } from "./setup";
import { query, queryOne } from "@/lib/dsql";
import { requireScope, scopeErrorResponse, ORG_COOKIE } from "@/lib/auth/scope";
import { resolveDataId } from "@/lib/auth/session-scope";
import { getServerSession, getSessionGate, getSessionSecurity, requireUser } from "@/lib/supabase/server";
import { redeemEmailCode, createEmailCode } from "@/lib/security/step-up";
import { spendRecoveryCode, takeGuess, MAX_GUESSES } from "@/lib/security/session-state";
import { policyOutcome } from "@/lib/security/two-step-policy";
import { hashRecoveryCode } from "@/lib/security/recovery-codes";
import { POST as enrol } from "@/app/api/account/two-step/enroll/route";
import { POST as verify } from "@/app/api/account/two-step/verify/route";
import { POST as challenge } from "@/app/api/account/two-step/challenge/route";
import { GET as carryOn } from "@/app/api/account/two-step/continue/route";
import { POST as recovery } from "@/app/api/account/two-step/recovery/route";
import { DELETE as removeFactor } from "@/app/api/account/two-step/factors/[id]/route";
import { GET as resetOptions, POST as askReset } from "@/app/api/account/two-step/reset-request/route";
import { POST as doReset } from "@/app/api/team/[id]/reset-two-step/route";
import { POST as transfer } from "@/app/api/team/transfer-ownership/route";
import { GET as getPolicy, PUT as putPolicy } from "@/app/api/org-security/route";
import { GET as stepUpInfo, POST as stepUp } from "@/app/api/account/step-up/route";
import { GET as sessions } from "@/app/api/account/sessions/route";
import { DELETE as dropSession } from "@/app/api/account/sessions/[id]/route";
import { POST as everywhere } from "@/app/api/account/sessions/sign-out-everywhere/route";
import { POST as createKey } from "@/app/api/api-keys/route";
import { POST as exportAll } from "@/app/api/workspace/export/route";
import { GET as notifications } from "@/app/api/notifications/route";

const SERVICE = `e30.${Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url")}.s`;
const ANON = `e30.${Buffer.from(JSON.stringify({ role: "anon" })).toString("base64url")}.s`;

describeDb("account security", () => {
  const ids: string[] = [];
  let owner: FakeUser;
  let org: TestOrg;

  function user(): FakeUser {
    const id = randomUUID();
    const u: FakeUser = { id, email: `sec14-${id.slice(0, 8)}@example.test`, password: "Correct-horse-1", factors: [] };
    users.set(id, u);
    ids.push(id);
    return u;
  }
  function signIn(u: FakeUser, o: Partial<FakeToken> & { device?: string } = {}) {
    const { device, ...rest } = o;
    h.token = { user: u.id, session: randomUUID(), aal: "aal1", authAt: Date.now(), totpAt: null, ...rest } satisfies FakeToken;
    h.cookies.clear();
    h.cookies.set("kh_device", device ?? "a".repeat(32));
    h.headers = { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/126", "x-forwarded-for": "203.0.113.9" };
    return token()!;
  }
  const stale = () => Date.now() - 60 * 60 * 1000;
  async function member(o: TestOrg, u: FakeUser, role: string): Promise<string> {
    const id = randomUUID();
    await query(`INSERT INTO memberships (id, org_id, user_id, role, status, invited_email, accepted_at) VALUES ($1, $2, $3, $4, 'active', $5, NOW())`, [id, o.orgId, u.id, role, u.email]);
    return id;
  }
  async function enable(u: FakeUser): Promise<string[]> {
    const s = (await (await enrol(req("/x", { method: "POST", json: {} }))).json()) as { factorId: string; secret: string; qr: string };
    expect(s.secret).toBe("SECRETKEY");
    expect(s.qr).toContain("data:image");
    const r = await verify(req("/x", { method: "POST", json: { factor_id: s.factorId, code: GOOD } }));
    expect(r.status).toBe(200);
    void u;
    return ((await r.json()) as { recovery_codes: string[] }).recovery_codes;
  }
  const mails = (u: FakeUser, kind: string) => query<{ body: string; subject: string }>(`SELECT subject, body FROM notification_outbox WHERE user_id = $1 AND data LIKE $2`, [u.id, `%security.${kind}"%`]);

  beforeAll(async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = ANON;
    owner = user();
    org = await createTestOrg(`sec14 ${owner.id.slice(0, 6)}`);
    ids.push(org.dataId);
    await query(`UPDATE memberships SET user_id = $2, invited_email = $3 WHERE org_id = $1 AND role = 'owner'`, [org.orgId, owner.id, owner.email]);
  });
  beforeEach(() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = ANON;
    h.adminDeletes.length = 0;
  });
  afterAll(async () => {
    await cleanupDataIds([...new Set(ids)]);
    for (const id of ids) await query(`DELETE FROM memberships WHERE user_id = $1`, [id]);
  });

  it("takes the identity from the verified token, never from the editable cookie user", async () => {
    const a = user();
    const victim = user();
    signIn(a, { cookieUserId: victim.id });
    expect(await getServerSession()).toBeNull();
    signIn(a);
    const s = await getServerSession();
    expect(s?.user.id).toBe(a.id);
    expect(s?.user.email).toBe(a.email);
  });

  it("refuses a token the auth server does not accept, even when cookie and token agree", async () => {
    const victim = user();
    signIn(victim);
    h.forged = true;
    expect(await getServerSession()).toBeNull();
    expect(await getSessionSecurity()).toBeNull();
    h.forged = false;
    expect((await getServerSession())?.user.id).toBe(victim.id);
  });

  it("an authenticator enrolled straight at the auth server opens nothing and locks nobody out", async () => {
    const u = user();
    const thief = signIn(u, { authAt: stale() });
    await requireUser();
    // The browser client can do this with any session.
    u.factors.push({ id: "rogue", status: "verified", friendly_name: "x", created_at: new Date().toISOString() });
    Object.assign(thief, { aal: "aal2", totpAt: Date.now() });
    expect((await createKey(req("/x", { method: "POST", json: { name: "k" } }))).status).toBe(403);
    expect((await enrol(req("/x", { method: "POST", json: {} }))).status).toBe(403);
    expect((await verify(req("/x", { method: "POST", json: { factor_id: "rogue", code: GOOD } }))).status).toBe(403);
    const policy = { requireTwoStep: true, graceUntil: null, acceptSso: false };
    expect(policyOutcome(policy, (await getSessionSecurity())!)).toBe("setup_required");
    // The owner signs in as before, and adding their own authenticator throws the stranger's out.
    signIn(u);
    expect((await requireUser()).user.id).toBe(u.id);
    const on = await carryOn(req("/api/account/two-step/continue?next=/crm", {}));
    expect(new URL(on.headers.get("location")!).pathname).toBe("/crm");
    expect(on.headers.get("set-cookie")).toContain("kh_2s=1");
    expect(new URL((await carryOn(req("/api/account/two-step/continue?next=//evil.test", {}))).headers.get("location")!).pathname).toBe("/home");
    expect((await verify(req("/x", { method: "POST", json: { factor_id: "rogue", code: GOOD } }))).status).toBe(404);
    const codes = await enable(u);
    expect(codes).toHaveLength(10);
    expect(u.factors.map((f) => f.id)).not.toContain("rogue");

    // Reaching the second level at the auth server with a later stray factor does not count either.
    u.factors.push({ id: "rogue2", status: "verified", friendly_name: "x", created_at: new Date().toISOString() });
    signIn(u, { aal: "aal2", totpAt: Date.now() });
    await expect(requireUser()).rejects.toMatchObject({ code: "two_step_required" });
    expect(await getSessionGate()).toBe("challenge");
    expect((await carryOn(req("/api/account/two-step/continue?next=/crm", {}))).status).toBe(403);

    // Switched off at the auth server: reported, grants dropped, and old recovery codes die with the next set-up.
    u.factors = [];
    signIn(u);
    await requireUser();
    expect(await mails(u, "twoStepOff")).toHaveLength(1);
    const fresh = await enable(u);
    expect(fresh).toHaveLength(10);
    expect(await spendRecoveryCode(u.id, hashRecoveryCode(u.id, codes[0]))).toBe(false);
    expect(await spendRecoveryCode(u.id, hashRecoveryCode(u.id, fresh[0]))).toBe(true);
  });

  it("sign out everywhere also refuses a session this app never saw", async () => {
    const u = user();
    const unseen = { ...signIn(u, { authAt: stale() }) };
    const here = signIn(u, { authAt: stale() });
    expect((await everywhere(req("/x", { method: "POST" }))).status).toBe(200);
    expect((await requireUser()).user.id).toBe(u.id);
    h.token = unseen;
    await expect(requireUser()).rejects.toThrow("UNAUTHORIZED");
    expect(await getSessionGate()).toBe("revoked");
    h.token = here;
    expect(await getSessionGate()).toBe("ok");
    signIn(u, { authAt: Date.now() + 1500 });
    expect((await requireUser()).user.id).toBe(u.id);
  });

  it("enrols, hands out hashed single use recovery codes once, and then challenges every new session", async () => {
    const u = user();
    signIn(u);
    const codes = await enable(u);
    expect(codes).toHaveLength(10);
    const stored = await query<{ code_hash: string }>(`SELECT code_hash FROM account_recovery_codes WHERE user_id = $1`, [u.id]);
    expect(stored).toHaveLength(10);
    expect(stored.some((r) => codes.includes(r.code_hash))).toBe(false);
    expect(await mails(u, "twoStepOn")).toHaveLength(1);

    // A new sign in with the password only.
    signIn(u);
    await expect(requireUser()).rejects.toMatchObject({ name: "TwoStepError", code: "two_step_required" });
    expect(await getServerSession()).toBeNull();
    expect(await getSessionGate()).toBe("challenge");
    const res = await notifications();
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "two_step_required", url: "/auth/two-step" });
    const scopeRes = await requireScope({ area: "crm" }).then(() => null, scopeErrorResponse);
    expect(scopeRes?.status).toBe(403);
    expect(await scopeRes!.json()).toMatchObject({ error: "two_step_required" });

    expect((await challenge(req("/x", { method: "POST", json: { code: "000000" } }))).status).toBe(400);
    expect((await challenge(req("/x", { method: "POST", json: { code: GOOD } }))).status).toBe(200);
    expect((await requireScope({ area: "crm" })).userId).toBe(u.id);

    // A recovery code lets exactly one session in, once.
    const t = signIn(u);
    const ok = await recovery(req("/x", { method: "POST", json: { code: codes[0].toLowerCase() } }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ codes_left: 9 });
    expect((await requireUser()).user.id).toBe(u.id);
    expect(await getServerSession()).not.toBeNull();
    expect(await mails(u, "recoveryUsed")).toHaveLength(1);
    signIn(u);
    await expect(requireUser()).rejects.toMatchObject({ code: "two_step_required" });
    expect((await recovery(req("/x", { method: "POST", json: { code: codes[0] } }))).status).toBe(400);
    void t;
  });

  it("lets one of many parallel uses of a recovery code win, and locks parallel guessing", async () => {
    const u = user();
    signIn(u);
    const codes = await enable(u);
    const wins = await Promise.all(Array.from({ length: 8 }, () => spendRecoveryCode(u.id, hashRecoveryCode(u.id, codes[1]))));
    expect(wins.filter(Boolean)).toHaveLength(1);
    const g = user();
    const taken = await Promise.all(Array.from({ length: 20 }, () => takeGuess(g.id)));
    expect(taken.filter(Boolean)).toHaveLength(MAX_GUESSES);
    signIn(u);
    let locked = 0;
    for (let i = 0; i < 8; i++) if ((await challenge(req("/x", { method: "POST", json: { code: "000000" } }))).status === 429) locked++;
    expect(locked).toBe(2);
    // Locked means locked, even for the right code.
    expect((await challenge(req("/x", { method: "POST", json: { code: GOOD } }))).status).toBe(429);
  });

  it("removes an authenticator only with a fresh code, and never through a weak admin key", async () => {
    const u = user();
    signIn(u);
    const codes = await enable(u);
    const id = u.factors[0].id;
    const ctx = { params: Promise.resolve({ id }) };
    expect((await removeFactor(req("/x", { method: "DELETE", json: {} }), ctx)).status).toBe(400);
    expect((await removeFactor(req("/x", { method: "DELETE", json: { code: "000000" } }), { params: Promise.resolve({ id }) })).status).toBe(400);
    // Lost device: in with a recovery code, then the admin path, which must fail closed on a public key.
    signIn(u);
    await recovery(req("/x", { method: "POST", json: { code: codes[2] } }));
    const closed = await removeFactor(req("/x", { method: "DELETE", json: {} }), { params: Promise.resolve({ id }) });
    expect(closed.status).toBe(503);
    expect(((await closed.json()) as { detail: string }).detail).toContain("not a service role key");
    expect(u.factors).toHaveLength(1);
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE;
    expect((await removeFactor(req("/x", { method: "DELETE", json: {} }), { params: Promise.resolve({ id }) })).status).toBe(200);
    expect(u.factors).toHaveLength(0);
    expect(await query(`SELECT id FROM account_recovery_codes WHERE user_id = $1`, [u.id])).toHaveLength(0);
    expect((await queryOne<{ two_step_enabled_at: string | null }>(`SELECT two_step_enabled_at FROM account_security WHERE user_id = $1`, [u.id]))?.two_step_enabled_at).toBeNull();
    expect(await mails(u, "twoStepOff")).toHaveLength(1);
  });

  it("an old session cannot enrol its own authenticator or do dangerous things without confirming", async () => {
    const u = user();
    const t = signIn(u, { authAt: stale() });
    for (const res of [
      await enrol(req("/x", { method: "POST", json: {} })),
      await createKey(req("/x", { method: "POST", json: { name: "k" } })),
      await exportAll(req("/x", { method: "POST" })),
    ]) {
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: "step_up_required" });
    }
    expect(u.factors).toHaveLength(0);
    expect(await (await stepUpInfo()).json()).toMatchObject({ methods: ["password", "email_code"] });
    expect((await stepUp(req("/x", { method: "POST", json: { method: "password", value: "nope" } }))).status).toBe(400);
    expect((await createKey(req("/x", { method: "POST", json: { name: "k" } }))).status).toBe(403);
    expect((await stepUp(req("/x", { method: "POST", json: { method: "password", value: u.password } }))).status).toBe(200);
    expect((await createKey(req("/x", { method: "POST", json: { name: "k" } }))).status).toBe(201);
    // Another session of the same person has proved nothing.
    signIn(u, { authAt: stale() });
    expect((await createKey(req("/x", { method: "POST", json: { name: "k2" } }))).status).toBe(403);
    // With two step on, the password is no longer enough.
    h.token = t;
    await enable(u);
    Object.assign(token()!, { totpAt: stale() });
    await query(`UPDATE account_sessions SET step_up_until = NULL, second_factor_at = NOW() - INTERVAL '1 hour' WHERE user_id = $1`, [u.id]);
    expect((await stepUp(req("/x", { method: "POST", json: { method: "password", value: u.password } }))).status).toBe(400);
    expect((await createKey(req("/x", { method: "POST", json: { name: "k3" } }))).status).toBe(403);
  });

  it("emailed codes are hashed, single use under a race, and stop after five tries", async () => {
    const u = user();
    const s = randomUUID();
    const code = await createEmailCode(u.id, s);
    expect((await queryOne<{ code_hash: string }>(`SELECT code_hash FROM account_step_up_codes WHERE session_id = $1`, [s]))?.code_hash).not.toContain(code);
    const other = user();
    expect(await redeemEmailCode(other.id, s, code)).toBe(false);
    const wins = await Promise.all(Array.from({ length: 4 }, () => redeemEmailCode(u.id, s, code)));
    expect(wins.filter(Boolean)).toHaveLength(1);
    const again = await createEmailCode(u.id, s);
    for (let i = 0; i < 5; i++) expect(await redeemEmailCode(u.id, s, again === "000000" ? "000001" : "000000")).toBe(false);
    expect(await redeemEmailCode(u.id, s, again)).toBe(false);
  });

  it("enforces the workspace rule on API and pages after the grace date, with clear errors", async () => {
    const admin = user();
    const staff = user();
    await member(org, admin, "admin");
    await member(org, staff, "member");
    const body = (grace: string | null) => ({ require_two_step: true, grace_until: grace, accept_sso: false });
    const inOrg = () => h.cookies.set(ORG_COOKIE, org.orgId);

    signIn(admin);
    inOrg();
    const refused = await putPolicy(req("/x", { method: "PUT", json: body(null) }));
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "enable_yours_first" });
    await enable(admin);
    expect((await putPolicy(req("/x", { method: "PUT", json: body(new Date(Date.now() + 100 * 86_400_000).toISOString()) }))).status).toBe(400);
    expect((await putPolicy(req("/x", { method: "PUT", json: body(new Date(Date.now() + 5 * 86_400_000).toISOString()) }))).status).toBe(200);
    expect(await (await getPolicy()).json()).toMatchObject({ policy: { require_two_step: true, grace_days_left: 5 } });

    signIn(staff);
    inOrg();
    expect((await requireScope({ area: "crm" })).orgId).toBe(org.orgId); // grace
    await query(`UPDATE org_security_policies SET grace_until = NOW() - INTERVAL '1 minute' WHERE user_id = $1`, [org.dataId]);
    const res = await requireScope({ area: "crm" }).then(() => null, scopeErrorResponse);
    expect(res?.status).toBe(403);
    expect(await res!.json()).toMatchObject({ error: "two_step_setup_required", url: "/auth/two-step/setup" });
    h.headers["x-pathname"] = "/crm";
    await expect(resolveDataId(staff.id)).rejects.toThrow("REDIRECT /auth/two-step/setup?next=%2Fcrm");
    h.headers["x-pathname"] = "/api/anything";
    await expect(resolveDataId(staff.id)).rejects.toMatchObject({ name: "TwoStepError" });
    // Their own workspace is unaffected, and setting it up opens the door.
    h.cookies.delete(ORG_COOKIE);
    expect((await requireScope({ area: "crm" })).dataId).toBe(staff.id);
    await enable(staff);
    inOrg();
    expect((await requireScope({ area: "crm" })).orgId).toBe(org.orgId);
    expect(await resolveDataId(staff.id)).toBe(org.dataId);
    // The last authenticator cannot be dropped while the rule holds.
    const keep = await removeFactor(req("/x", { method: "DELETE", json: { code: GOOD } }), { params: Promise.resolve({ id: staff.factors[0].id }) });
    expect(keep.status).toBe(409);
    expect(await keep.json()).toMatchObject({ error: "policy_requires_two_step" });

    const sso = user();
    await member(org, sso, "member");
    signIn(sso, { sso: true });
    inOrg();
    await expect(requireScope({ area: "crm" })).rejects.toMatchObject({ code: "TWO_STEP" });
    await query(`UPDATE org_security_policies SET accept_sso = TRUE WHERE user_id = $1`, [org.dataId]);
    expect((await requireScope({ area: "crm" })).orgId).toBe(org.orgId);
    expect((await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM audit_log WHERE user_id = $1 AND action = 'security.policy_changed'`, [org.dataId]))?.n).toBe("1");
    await query(`DELETE FROM org_security_policies WHERE user_id = $1`, [org.dataId]);
  });

  it("a member cannot change the rule", async () => {
    const staff = user();
    await member(org, staff, "member");
    signIn(staff);
    h.cookies.set(ORG_COOKIE, org.orgId);
    expect((await putPolicy(req("/x", { method: "PUT", json: { require_two_step: false, grace_until: null, accept_sso: false } }))).status).toBe(403);
  });

  it("lists devices, alerts on a new one once, and signs a device out at once", async () => {
    const u = user();
    const first = signIn(u, { device: "b".repeat(32) });
    await requireUser();
    expect(await mails(u, "newDevice")).toHaveLength(0); // the device the account began on
    signIn(u, { device: "b".repeat(32) });
    await requireUser();
    expect(await mails(u, "newDevice")).toHaveLength(0); // known device, new session
    const strange = signIn(u, { device: "c".repeat(32) });
    await Promise.all(Array.from({ length: 5 }, () => requireUser()));
    const alerts = await mails(u, "newDevice");
    expect(alerts).toHaveLength(1);
    expect(alerts[0].body).toContain("Chrome on macOS");
    expect(alerts[0].body).not.toContain("203.0.113.9");

    h.token = first;
    const list = ((await (await sessions()).json()) as { sessions: Array<{ id: string; current: boolean }> }).sessions;
    expect(list).toHaveLength(3);
    expect(list.filter((s) => s.current)).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(strange.session);
    // Nobody else can sign my device out.
    const other = user();
    signIn(other);
    expect((await dropSession(req("/x", { method: "DELETE" }), { params: Promise.resolve({ id: list.find((s) => !s.current)!.id }) })).status).toBe(404);

    h.token = first;
    const r = await everywhere(req("/x", { method: "POST" }));
    expect(await r.json()).toMatchObject({ signed_out: 2, complete: true });
    expect(h.signOuts).toContain("others");
    expect((await requireUser()).user.id).toBe(u.id);
    h.token = strange;
    await expect(requireUser()).rejects.toThrow("UNAUTHORIZED");
    expect(await getSessionGate()).toBe("revoked");
    expect(await getServerSession()).toBeNull();
  });

  it("an admin can reset a member's two step only on the member's request, once, with a real admin key", async () => {
    const admin = user();
    const staff = user();
    await member(org, admin, "admin");
    const staffMembership = await member(org, staff, "member");
    signIn(staff);
    await enable(staff);
    const ctx = () => ({ params: Promise.resolve({ id: staffMembership }) });
    const asAdmin = () => {
      signIn(admin);
      h.cookies.set(ORG_COOKIE, org.orgId);
    };
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE;
    asAdmin();
    const early = await doReset(req("/x", { method: "POST" }), ctx());
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ error: "no_request" });

    // The member, stuck at the second step, asks.
    signIn(staff);
    expect(((await (await resetOptions()).json()) as { workspaces: Array<{ id: string }> }).workspaces.map((w) => w.id)).toEqual([org.orgId]);
    expect((await askReset(req("/x", { method: "POST", json: { org_id: "someone-elses" } }))).status).toBe(404);
    expect((await askReset(req("/x", { method: "POST", json: { org_id: org.orgId } }))).status).toBe(200);
    expect(await mails(staff, "resetRequested")).toHaveLength(1);

    process.env.SUPABASE_SERVICE_ROLE_KEY = ANON;
    asAdmin();
    const closed = await doReset(req("/x", { method: "POST" }), ctx());
    expect(closed.status).toBe(503);
    expect(await closed.json()).toMatchObject({ error: "admin_key_unusable" });
    expect(h.adminDeletes).toHaveLength(0);

    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE;
    const done = await Promise.all(Array.from({ length: 4 }, () => doReset(req("/x", { method: "POST" }), ctx())));
    expect(done.filter((r) => r.status === 200)).toHaveLength(1);
    expect(staff.factors).toHaveLength(0);
    expect(await mails(staff, "resetDone")).toHaveLength(1);
    expect((await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM audit_log WHERE user_id = $1 AND action = 'security.member_two_step_reset'`, [org.dataId]))?.n).toBe("1");
    expect(await query(`SELECT session_id FROM account_sessions WHERE user_id = $1 AND revoked_at IS NULL`, [staff.id])).toHaveLength(0);
  });

  it("transfers a client workspace once, under a race, after confirming; a personal one never", async () => {
    const boss = user();
    const a = user();
    const b = user();
    signIn(boss);
    const personal = await requireScope();
    ids.push(personal.dataId);
    expect((await transfer(req("/x", { method: "POST", json: { membership_id: "x" } }))).status).toBe(409);

    const client = await createTestOrg(`sec14 client ${boss.id.slice(0, 6)}`);
    ids.push(client.dataId);
    await query(`UPDATE organizations SET owner_user_id = id WHERE id = $1`, [client.orgId]);
    await query(`UPDATE memberships SET user_id = $2 WHERE org_id = $1 AND role = 'owner'`, [client.orgId, boss.id]);
    ids.push(client.orgId);
    const ma = await member(client, a, "admin");
    const mb = await member(client, b, "member");
    signIn(boss, { authAt: stale() });
    h.cookies.set(ORG_COOKIE, client.orgId);
    expect(await (await transfer(req("/x", { method: "POST", json: { membership_id: ma } }))).json()).toMatchObject({ error: "step_up_required", action: "owner_transfer" });
    Object.assign(token()!, { authAt: Date.now() });
    const rs = await Promise.all([ma, mb, ma, mb].map((id) => transfer(req("/x", { method: "POST", json: { membership_id: id } }))));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    const owners = await query<{ user_id: string }>(`SELECT user_id FROM memberships WHERE org_id = $1 AND role = 'owner' AND status = 'active'`, [client.orgId]);
    expect(owners).toHaveLength(1);
    expect([a.id, b.id]).toContain(owners[0].user_id);
    void api;
  });
});
