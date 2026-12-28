/**
 * What it costs to work out whose data a request may touch: the workspace and its two step rule come in one query, and
 * nothing is remembered between requests, so a changed role or rule applies to the next one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ requireUser: vi.fn(), getSessionSecurity: vi.fn(), query: vi.fn(), queryOne: vi.fn(), cookieGet: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ requireUser: m.requireUser, getSessionSecurity: m.getSessionSecurity, createClient: vi.fn(), createAdminClient: vi.fn() }));
vi.mock("@/lib/dsql", () => ({ query: m.query, queryOne: m.queryOne, withRetry: <T>(f: () => T) => f() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: m.cookieGet }), headers: async () => new Headers({ "x-pathname": "/api/x" }) }));

import { requireScope } from "@/lib/auth/scope";
import { resolveDataId } from "@/lib/auth/session-scope";

const PERSONAL = { id: "org-p", name: "p", slug: "p", owner_user_id: "u1", settings: null };
const SHOP = { id: "org-s", name: "s", slug: "s", owner_user_id: "owner1", settings: null };
const NO_RULE = { require_two_step: null, grace_until: null, accept_sso: null };
const RULE = { require_two_step: true, grace_until: null, accept_sso: false };
const SESSION = { hasFactor: false, aal: "aal1", recoveryUntil: null, viaSso: false };

interface Db { personal?: object | null; member?: object | null; policy?: object | null; noPolicyTable?: boolean; policyDown?: boolean }
let db: Db;
const fail = (code: string) => Object.assign(new Error(code), { code });

beforeEach(() => {
  db = { personal: { ...PERSONAL, ...NO_RULE }, member: null };
  m.requireUser.mockReset().mockResolvedValue({ user: { id: "u1", email: "u@x.io" }, security: SESSION });
  m.getSessionSecurity.mockReset().mockResolvedValue({ ...SESSION, userId: "u1" });
  m.query.mockReset().mockResolvedValue([]);
  m.cookieGet.mockReset().mockReturnValue(undefined);
  m.queryOne.mockReset().mockImplementation(async (sql: string) => {
    if (sql.includes("org_security_policies")) {
      if (db.noPolicyTable) throw fail("42P01");
      if (db.policyDown) throw fail("08006");
    }
    if (sql.includes("FROM org_security_policies")) return db.policy ?? null;
    if (sql.includes("FROM memberships m")) return db.member ?? null;
    return db.personal ?? null;
  });
});

const reads = () => m.queryOne.mock.calls.length + m.query.mock.calls.length;

describe("requireScope queries", () => {
  it("needs one for your own workspace", async () => {
    expect((await requireScope({ area: "crm" })).dataId).toBe("u1");
    expect(reads()).toBe(1);
  });

  it("needs one more for another workspace, plus the owner's role changes", async () => {
    m.cookieGet.mockReturnValue({ value: "org-s" });
    db.member = { ...SHOP, role: "member", ...NO_RULE };
    const s = await requireScope({ area: "crm" });
    expect(s.dataId).toBe("owner1");
    expect(s).not.toHaveProperty("require_two_step");
    expect(m.queryOne).toHaveBeenCalledTimes(2);
    expect(m.query).toHaveBeenCalledTimes(1);
  });

  it("applies a changed role, removal and two step rule to the next request", async () => {
    m.cookieGet.mockReturnValue({ value: "org-s" });
    db.member = { ...SHOP, role: "manager", ...NO_RULE };
    expect((await requireScope({ area: "crm", edit: true })).role).toBe("manager");
    db.member = { ...SHOP, role: "viewer", ...NO_RULE };
    await expect(requireScope({ area: "crm", edit: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    db.member = { ...SHOP, role: "viewer", ...RULE };
    await expect(requireScope()).rejects.toMatchObject({ code: "TWO_STEP", message: "two_step_setup_required" });
    db.member = null;
    expect((await requireScope()).dataId).toBe("u1");
  });

  it("enforces the rule that arrived with your own workspace", async () => {
    db.personal = { ...PERSONAL, ...RULE };
    await expect(requireScope()).rejects.toMatchObject({ code: "TWO_STEP" });
  });

  it("still works before the policy table exists", async () => {
    db.noPolicyTable = true;
    m.cookieGet.mockReturnValue({ value: "org-s" });
    db.member = { ...SHOP, role: "member" };
    expect((await requireScope()).dataId).toBe("owner1");
  });

  it("stops the request when the rule cannot be read", async () => {
    db.policyDown = true;
    await expect(requireScope()).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });
});

describe("resolveDataId queries", () => {
  it("needs one, with or without a workspace cookie", async () => {
    expect(await resolveDataId("u1")).toBe("u1");
    expect(reads()).toBe(1);
    m.queryOne.mockClear();
    m.cookieGet.mockReturnValue({ value: "org-s" });
    db.member = { owner_user_id: "owner1", ...NO_RULE };
    expect(await resolveDataId("u1")).toBe("owner1");
    expect(reads()).toBe(1);
  });

  it("enforces the joined rule, and reads your own when the cookie names a workspace you are not in", async () => {
    m.cookieGet.mockReturnValue({ value: "org-s" });
    db.member = { owner_user_id: "owner1", ...RULE };
    await expect(resolveDataId("u1")).rejects.toMatchObject({ code: "two_step_setup_required" });
    db.member = null;
    db.policy = RULE;
    await expect(resolveDataId("u1")).rejects.toMatchObject({ code: "two_step_setup_required" });
  });

  it("never skips a rule it could not read", async () => {
    m.cookieGet.mockReturnValue({ value: "org-s" });
    db.member = { owner_user_id: "owner1" };
    db.policyDown = true;
    await expect(resolveDataId("u1")).rejects.toThrow("08006");
  });
});
