import { describe, expect, it } from "vitest";
import { decodeSessionClaims, verifiedFactorCount } from "../claims";
import { serviceKeyProblem } from "../admin-auth";
import { deviceLabel, ipPrefix } from "../devices";
import { generateRecoveryCodes, hashRecoveryCode, normaliseRecoveryCode } from "../recovery-codes";
import { challengeNeeded, graceDaysLeft, NO_POLICY, policyOutcome, resetRefusal, stepUpMethods, stepUpSatisfied, validatePolicyChange, STEP_UP_MS, type OrgTwoStepPolicy, type SessionFacts } from "../two-step-policy";

const NOW = Date.UTC(2026, 10, 25);
const DAY = 86_400_000;
const facts = (p: Partial<SessionFacts> = {}): SessionFacts => ({ hasFactor: false, aal: "aal1", recoveryUntil: null, viaSso: false, ...p });
const policy = (p: Partial<OrgTwoStepPolicy> = {}): OrgTwoStepPolicy => ({ requireTwoStep: true, graceUntil: null, acceptSso: false, ...p });
const jwt = (p: object) => `${Buffer.from("{}").toString("base64url")}.${Buffer.from(JSON.stringify(p)).toString("base64url")}.sig`;

describe("second step", () => {
  it("is owed by any session of an account that has a factor, whatever the policy", () => {
    expect(challengeNeeded(facts({ hasFactor: true }), NOW)).toBe(true);
    expect(challengeNeeded(facts({ hasFactor: true, aal: "aal2" }), NOW)).toBe(false);
    expect(challengeNeeded(facts(), NOW)).toBe(false);
    expect(policyOutcome(NO_POLICY, facts({ hasFactor: true }), NOW)).toBe("challenge_required");
  });
  it("a recovery grant counts only until it ends", () => {
    expect(challengeNeeded(facts({ hasFactor: true, recoveryUntil: NOW + 1 }), NOW)).toBe(false);
    expect(challengeNeeded(facts({ hasFactor: true, recoveryUntil: NOW }), NOW)).toBe(true);
  });
  it("a recovery grant does not stand in for setting two step up", () => {
    expect(policyOutcome(policy(), facts({ recoveryUntil: NOW + DAY }), NOW)).toBe("setup_required");
  });
});

describe("workspace policy", () => {
  it("lets people in until the grace date, and not a moment longer", () => {
    expect(policyOutcome(policy({ graceUntil: NOW + 1 }), facts(), NOW)).toBe("grace");
    expect(policyOutcome(policy({ graceUntil: NOW }), facts(), NOW)).toBe("setup_required");
    expect(policyOutcome(policy(), facts(), NOW)).toBe("setup_required");
  });
  it("is met by a used factor", () => expect(policyOutcome(policy(), facts({ hasFactor: true, aal: "aal2" }), NOW)).toBe("ok"));
  it("grace never excuses a factor that exists but was not used", () => expect(policyOutcome(policy({ graceUntil: NOW + DAY }), facts({ hasFactor: true }), NOW)).toBe("challenge_required"));
  it("accepts single sign-on only when the workspace says so", () => {
    expect(policyOutcome(policy(), facts({ viaSso: true }), NOW)).toBe("setup_required");
    expect(policyOutcome(policy({ acceptSso: true }), facts({ viaSso: true }), NOW)).toBe("ok");
  });
  it("counts grace days", () => {
    expect(graceDaysLeft(policy({ graceUntil: NOW + 1.2 * DAY }), NOW)).toBe(2);
    expect(graceDaysLeft(policy({ graceUntil: NOW - DAY }), NOW)).toBe(0);
    expect(graceDaysLeft(NO_POLICY, NOW)).toBeNull();
  });
  it("can be turned on only by someone who has it, with a bounded grace", () => {
    const on = { requireTwoStep: true, graceUntil: null, acceptSso: false };
    expect(validatePolicyChange(on, { hasFactor: false }, NOW)).toBe("enable_yours_first");
    expect(validatePolicyChange(on, { hasFactor: true }, NOW)).toBeNull();
    expect(validatePolicyChange({ ...on, graceUntil: NOW + 91 * DAY }, { hasFactor: true }, NOW)).toBe("grace_too_long");
    expect(validatePolicyChange({ ...on, requireTwoStep: false }, { hasFactor: false }, NOW)).toBeNull();
  });
});

describe("admin reset", () => {
  const ask = { actorUserId: "a", actorRole: "admin", targetUserId: "t", targetRole: "member", hasLiveRequest: true };
  it("needs the member's own live request", () => {
    expect(resetRefusal(ask)).toBeNull();
    expect(resetRefusal({ ...ask, hasLiveRequest: false })).toBe("no_request");
    expect(resetRefusal({ ...ask, actorRole: "owner", hasLiveRequest: false })).toBe("no_request");
  });
  it("never reaches yourself, the owner, an equal or a superior", () => {
    expect(resetRefusal({ ...ask, targetUserId: "a" })).toBe("self");
    expect(resetRefusal({ ...ask, actorRole: "owner", targetRole: "owner" })).toBe("owner");
    expect(resetRefusal({ ...ask, targetRole: "admin" })).toBe("above_role");
    expect(resetRefusal({ ...ask, actorRole: "manager", targetRole: "viewer" })).toBe("above_role");
    expect(resetRefusal({ ...ask, actorRole: "owner", targetRole: "admin" })).toBeNull();
  });
});

describe("step up", () => {
  const s = { hasFactor: false, lastAuthAt: null, lastSecondFactorAt: null, stepUpUntil: null };
  it("with a factor only the factor counts", () => {
    expect(stepUpMethods({ hasFactor: true, hasPassword: true })).toEqual(["totp", "recovery_code"]);
    expect(stepUpSatisfied({ ...s, hasFactor: true, lastAuthAt: NOW }, NOW)).toBe(false);
    expect(stepUpSatisfied({ ...s, hasFactor: true, lastSecondFactorAt: NOW - 1000 }, NOW)).toBe(true);
  });
  it("a fresh sign in counts without one, an old one does not", () => {
    expect(stepUpSatisfied({ ...s, lastAuthAt: NOW - STEP_UP_MS + 1 }, NOW)).toBe(true);
    expect(stepUpSatisfied({ ...s, lastAuthAt: NOW - STEP_UP_MS }, NOW)).toBe(false);
    expect(stepUpSatisfied({ ...s, lastAuthAt: NOW + DAY }, NOW)).toBe(false);
    expect(stepUpSatisfied(s, NOW)).toBe(false);
  });
  it("a grant expires", () => {
    expect(stepUpSatisfied({ ...s, stepUpUntil: NOW + 1 }, NOW)).toBe(true);
    expect(stepUpSatisfied({ ...s, stepUpUntil: NOW }, NOW)).toBe(false);
  });
});

describe("claims", () => {
  it("reads level, session and proof times, ignoring token refreshes", () => {
    const c = decodeSessionClaims(jwt({ sub: "u", aal: "aal2", session_id: "s", email: "é@x.com", amr: [{ method: "token_refresh", timestamp: 900 }, { method: "totp", timestamp: 500 }, { method: "password", timestamp: 400 }] }));
    expect(c).toEqual({ userId: "u", email: "é@x.com", sessionId: "s", aal: "aal2", lastAuthAt: 500_000, lastSecondFactorAt: 500_000, viaSso: false });
  });
  it("anything odd is the lower level or nothing", () => {
    expect(decodeSessionClaims(jwt({ sub: "u", aal: "aal9" }))?.aal).toBe("aal1");
    expect(decodeSessionClaims(jwt({ aal: "aal2" }))).toBeNull();
    expect(decodeSessionClaims("a.b")).toBeNull();
    expect(decodeSessionClaims("a.%%%.c")).toBeNull();
    expect(decodeSessionClaims(undefined)).toBeNull();
  });
  it("only verified factors count", () => {
    expect(verifiedFactorCount({ factors: [{ status: "unverified" }, { status: "verified" }] })).toBe(1);
    expect(verifiedFactorCount({})).toBe(0);
  });
});

describe("recovery codes", () => {
  it("are unique, forgiving to type, and bound to the person", () => {
    const codes = generateRecoveryCodes();
    expect(new Set(codes).size).toBe(10);
    expect(codes[0]).toMatch(/^([A-HJ-NP-Z2-9]{4}-){3}[A-HJ-NP-Z2-9]{4}$/);
    expect(hashRecoveryCode("u", codes[0].toLowerCase().replace(/-/g, " "))).toBe(hashRecoveryCode("u", codes[0]));
    expect(hashRecoveryCode("u", codes[0])).not.toBe(hashRecoveryCode("v", codes[0]));
    expect(normaliseRecoveryCode("short")).toBeNull();
    expect(hashRecoveryCode("u", codes[0])).not.toContain(codes[0].replace(/-/g, ""));
  });
});

describe("admin key", () => {
  it("fails closed on a missing, public or unreadable key", () => {
    expect(serviceKeyProblem("")).toBe("missing");
    expect(serviceKeyProblem(jwt({ role: "anon" }))).toBe("not_service_role");
    expect(serviceKeyProblem("sb_publishable_x")).toBe("not_service_role");
    expect(serviceKeyProblem("whatever")).toBe("not_service_role");
    expect(serviceKeyProblem("a.b.c")).toBe("not_service_role");
    expect(serviceKeyProblem(jwt({ role: "service_role" }))).toBeNull();
    expect(serviceKeyProblem("sb_secret_x")).toBeNull();
  });
});

describe("devices", () => {
  it("labels coarsely and never keeps the whole address", () => {
    expect(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126 Safari/537.36")).toBe("Chrome on macOS");
    expect(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Version/17.5 Mobile Safari/604.1")).toBe("Safari on iPhone");
    expect(deviceLabel(null)).toBe("Unknown device");
    expect(ipPrefix("203.0.113.9")).toBe("203.0.113.x");
    expect(ipPrefix("2001:db8:1:2:3::9")).toBe("2001:db8:1:…");
    expect(ipPrefix("unknown")).toBeNull();
  });
});
