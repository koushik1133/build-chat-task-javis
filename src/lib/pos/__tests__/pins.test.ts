import { describe, expect, it } from "vitest";
import { afterFailure, checkStaffToken, hashPin, isValidPin, lockState, PIN_LOCK_MS, PIN_MAX_FAILS, roleIsManager, signStaffToken, verifyPinHash } from "../pins";

describe("POS PINs", () => {
  it("accepts 4 to 6 digits only", () => {
    expect(["1234", "123456"].every(isValidPin)).toBe(true);
    expect(["123", "1234567", "12a4", "", " 1234"].some(isValidPin)).toBe(false);
    expect(() => hashPin("12")).toThrow();
  });
  it("hashes with scrypt and a random salt; verifies in constant time", () => {
    const a = hashPin("4821");
    const b = hashPin("4821");
    expect(a).toMatch(/^scrypt\$16384\$[\w-]+\$[\w-]+$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain("4821");
    expect(verifyPinHash("4821", a)).toBe(true);
    expect(verifyPinHash("4822", a)).toBe(false);
    expect(verifyPinHash("4821", null)).toBe(false);
    expect(verifyPinHash("4821", "md5$abc")).toBe(false);
    expect(verifyPinHash("4821", "scrypt$1$x$y")).toBe(false);
  });
  it("locks after five wrong guesses for 15 minutes", () => {
    const now = new Date("2026-01-01T10:00:00Z");
    let failed = 0;
    let locked: Date | null = null;
    for (let i = 0; i < PIN_MAX_FAILS; i++) ({ failed, lockedUntil: locked } = afterFailure(failed, now));
    expect(failed).toBe(0);
    expect(locked?.getTime()).toBe(now.getTime() + PIN_LOCK_MS);
    expect(lockState(locked, now)).toEqual({ locked: true, retryAfterSec: 900 });
    expect(lockState(locked, new Date(now.getTime() + PIN_LOCK_MS + 1)).locked).toBe(false);
    expect(afterFailure(1, now)).toEqual({ failed: 2, lockedUntil: null });
  });
  it("cashier tokens are bound to org, staff, expiry and the current PIN", () => {
    const hash = hashPin("1111");
    const exp = Date.now() + 60_000;
    const t = signStaffToken("org1", "s1", hash, exp);
    expect(checkStaffToken("org1", t, hash)).toBe("s1");
    expect(checkStaffToken("org2", t, hash)).toBeNull();
    expect(checkStaffToken("org1", t, hashPin("1111"))).toBeNull(); // PIN reset
    expect(checkStaffToken("org1", t.replace("s1.", "s2."), hash)).toBeNull();
    expect(checkStaffToken("org1", signStaffToken("org1", "s1", hash, Date.now() - 1), hash)).toBeNull();
    expect(checkStaffToken("org1", t, null)).toBeNull();
  });
  it("manager roles", () => {
    expect(["owner", "admin", "manager"].every(roleIsManager)).toBe(true);
    expect(["member", "viewer", null].some(roleIsManager)).toBe(false);
  });
});
