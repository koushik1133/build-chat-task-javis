import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { rateLimitAsync } from "@/lib/request-limits";

/**
 * Per-staff POS PINs (4-6 digits) so several cashiers can share one device,
 * plus manager PINs that approve price overrides, large discounts, voids and
 * refunds. PINs are stored as salted scrypt hashes on the staff profile and
 * every wrong guess counts towards a lockout.
 */

export const PIN_RE = /^\d{4,6}$/;
export const PIN_MAX_FAILS = 5;
export const PIN_LOCK_MS = 15 * 60_000;
const SCRYPT_N = 16384;
const KEYLEN = 32;

export function isValidPin(pin: unknown): pin is string {
  return typeof pin === "string" && PIN_RE.test(pin);
}

export class PinError extends Error {
  constructor(
    public readonly code: "invalid_pin" | "no_pin" | "locked" | "rate_limited" | "not_found" | "not_manager",
    message: string,
    public readonly retryAfterSec = 0
  ) {
    super(message);
    this.name = "PinError";
  }
}

/** `scrypt$N$<salt b64url>$<hash b64url>`; a fresh random salt per PIN. */
export function hashPin(pin: string, salt: Buffer = randomBytes(16)): string {
  if (!isValidPin(pin)) throw new PinError("invalid_pin", "A PIN is 4 to 6 digits");
  const hash = scryptSync(pin, salt, KEYLEN, { N: SCRYPT_N, r: 8, p: 1 });
  return `scrypt$${SCRYPT_N}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export function verifyPinHash(pin: string, stored: string | null | undefined): boolean {
  if (!stored || typeof pin !== "string" || !PIN_RE.test(pin)) return false;
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "scrypt") return false;
  const n = Number(parts[1]);
  if (!Number.isInteger(n) || n < 1024 || n > 1 << 20) return false;
  try {
    const salt = Buffer.from(parts[2], "base64url");
    const want = Buffer.from(parts[3], "base64url");
    const got = scryptSync(pin, salt, want.length, { N: n, r: 8, p: 1 });
    return want.length === got.length && timingSafeEqual(want, got);
  } catch {
    return false;
  }
}

export interface LockState {
  locked: boolean;
  retryAfterSec: number;
}

/** Pure: is the profile locked right now? */
export function lockState(lockedUntil: string | Date | null | undefined, now: Date = new Date()): LockState {
  if (!lockedUntil) return { locked: false, retryAfterSec: 0 };
  const ms = new Date(lockedUntil).getTime() - now.getTime();
  return ms > 0 ? { locked: true, retryAfterSec: Math.ceil(ms / 1000) } : { locked: false, retryAfterSec: 0 };
}

/** Pure: counters after one more wrong guess. The fifth wrong guess locks for 15 minutes and resets the count. */
export function afterFailure(failed: number, now: Date = new Date()): { failed: number; lockedUntil: Date | null } {
  const next = Math.max(0, Math.trunc(failed)) + 1;
  if (next >= PIN_MAX_FAILS) return { failed: 0, lockedUntil: new Date(now.getTime() + PIN_LOCK_MS) };
  return { failed: next, lockedUntil: null };
}

interface PinRow {
  id: string;
  display_name: string;
  active: boolean;
  pos_pin_hash: string | null;
  pos_pin_failed: number | null;
  pos_pin_locked_until: string | Date | null;
  pos_manager: boolean | null;
}

const PIN_COLS = "id, display_name, active, pos_pin_hash, pos_pin_failed, pos_pin_locked_until, pos_manager";

export interface PosStaff {
  id: string;
  name: string;
  manager: boolean;
  has_pin: boolean;
}

const toPosStaff = (r: PinRow): PosStaff => ({ id: r.id, name: r.display_name, manager: r.pos_manager === true, has_pin: Boolean(r.pos_pin_hash) });

/** Active staff for the cashier picker. Never returns the hash. */
export async function listPosStaff(dataId: string): Promise<PosStaff[]> {
  const rows = await query<PinRow>(`SELECT ${PIN_COLS} FROM staff_profiles WHERE user_id = $1 AND active = TRUE ORDER BY display_name ASC LIMIT 500`, [dataId]);
  return rows.map(toPosStaff);
}

/** True once any active POS manager has a PIN to approve with. */
export async function hasManagerPin(dataId: string): Promise<boolean> {
  const r = await queryOne<{ ok: number }>(`SELECT 1 AS ok FROM staff_profiles WHERE user_id = $1 AND active = TRUE AND pos_manager = TRUE AND pos_pin_hash IS NOT NULL LIMIT 1`, [dataId]);
  return Boolean(r);
}

/** Set (or clear with null) a staff member's PIN; optionally flag them as a POS manager. */
export async function setStaffPin(dataId: string, staffId: string, pin: string | null, opts: { manager?: boolean } = {}): Promise<PosStaff> {
  const sets = ["pos_pin_failed = 0", "pos_pin_locked_until = NULL", "updated_at = NOW()"];
  const params: unknown[] = [staffId, dataId];
  if (pin !== undefined) {
    params.push(pin === null ? null : hashPin(pin));
    sets.push(`pos_pin_hash = $${params.length}`);
  }
  if (opts.manager !== undefined) {
    params.push(opts.manager);
    sets.push(`pos_manager = $${params.length}`);
  }
  const rows = await query<PinRow>(`UPDATE staff_profiles SET ${sets.join(", ")} WHERE id = $1 AND user_id = $2 RETURNING ${PIN_COLS}`, params);
  if (rows.length === 0) throw new PinError("not_found", "Staff member not found");
  return toPosStaff(rows[0]);
}

/** Flag / unflag a POS manager without touching the PIN. */
export async function setPosManager(dataId: string, staffId: string, manager: boolean): Promise<PosStaff> {
  const rows = await query<PinRow>(`UPDATE staff_profiles SET pos_manager = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 RETURNING ${PIN_COLS}`, [staffId, dataId, manager]);
  if (rows.length === 0) throw new PinError("not_found", "Staff member not found");
  return toPosStaff(rows[0]);
}

/**
 * Check a staff PIN. Throws PinError on every failure: unknown staff, no PIN,
 * locked, rate limited, wrong PIN (which also counts towards the lockout).
 */
export async function verifyStaffPin(dataId: string, staffId: string, pin: string, opts: { requireManager?: boolean; now?: Date } = {}): Promise<PosStaff & { token: string; token_expires_at: string }> {
  const now = opts.now ?? new Date();
  // Coarse limiter in front of the per-profile lockout: 10 guesses a minute per staff member.
  const rl = await rateLimitAsync(`pos:pin:${dataId}:${staffId}`, 10, 60_000);
  if (!rl.allowed) throw new PinError("rate_limited", "Too many attempts. Wait a minute and try again.", 60);
  const row = await queryOne<PinRow>(`SELECT ${PIN_COLS} FROM staff_profiles WHERE id = $1 AND user_id = $2`, [staffId, dataId]);
  if (!row || !row.active) throw new PinError("not_found", "Staff member not found");
  if (!row.pos_pin_hash) throw new PinError("no_pin", "This staff member has no PIN yet");
  const lock = lockState(row.pos_pin_locked_until, now);
  if (lock.locked) throw new PinError("locked", "Too many wrong PINs. Try again later.", lock.retryAfterSec);
  if (!isValidPin(pin) || !verifyPinHash(pin, row.pos_pin_hash)) {
    const after = await withRetry(async () => {
      // Atomic increment; the lock is applied in the same statement once the limit is reached.
      const r = await query<{ pos_pin_locked_until: string | null }>(
        `UPDATE staff_profiles
            SET pos_pin_failed = CASE WHEN COALESCE(pos_pin_failed, 0) + 1 >= $3 THEN 0 ELSE COALESCE(pos_pin_failed, 0) + 1 END,
                pos_pin_locked_until = CASE WHEN COALESCE(pos_pin_failed, 0) + 1 >= $3 THEN $4::timestamptz ELSE pos_pin_locked_until END
          WHERE id = $1 AND user_id = $2 RETURNING pos_pin_locked_until`,
        [staffId, dataId, PIN_MAX_FAILS, new Date(now.getTime() + PIN_LOCK_MS).toISOString()]
      );
      return r[0] ?? null;
    });
    const nowLocked = lockState(after?.pos_pin_locked_until ?? null, now);
    if (nowLocked.locked) throw new PinError("locked", "Too many wrong PINs. Try again later.", nowLocked.retryAfterSec);
    throw new PinError("invalid_pin", "Wrong PIN");
  }
  if ((row.pos_pin_failed ?? 0) > 0 || row.pos_pin_locked_until) {
    await query(`UPDATE staff_profiles SET pos_pin_failed = 0, pos_pin_locked_until = NULL WHERE id = $1 AND user_id = $2`, [staffId, dataId]).catch(() => undefined);
  }
  if (opts.requireManager && row.pos_manager !== true) throw new PinError("not_manager", "A manager PIN is required");
  const exp = now.getTime() + STAFF_TOKEN_TTL_MS;
  return { ...toPosStaff(row), token: signStaffToken(dataId, row.id, row.pos_pin_hash, exp), token_expires_at: new Date(exp).toISOString() };
}

/* ── cashier token ───────────────────────────────────────────────────────── */

export const STAFF_TOKEN_TTL_MS = 12 * 60 * 60_000;

/**
 * Proof that a cashier typed their PIN on this device: `<staff id>.<expiry ms>.<hmac>`.
 * The HMAC key is the staff member's own PIN hash, so changing or clearing the
 * PIN invalidates every token issued for it and no extra secret is needed.
 */
export function signStaffToken(dataId: string, staffId: string, pinHash: string, expMs: number): string {
  const mac = createHmac("sha256", pinHash).update(`${dataId}|${staffId}|${expMs}`).digest("base64url");
  return `${staffId}.${expMs}.${mac}`;
}

export function checkStaffToken(dataId: string, token: string, pinHash: string | null | undefined, now: Date = new Date()): string | null {
  if (!pinHash || typeof token !== "string" || token.length > 300) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || exp < now.getTime()) return null;
  const want = Buffer.from(signStaffToken(dataId, parts[0], pinHash, exp));
  const got = Buffer.from(token);
  return want.length === got.length && timingSafeEqual(want, got) ? parts[0] : null;
}

/** The cashier a token belongs to, or null when it is missing, forged, expired or the PIN changed. */
export async function resolveStaffToken(dataId: string, token: string | null | undefined): Promise<PosStaff | null> {
  if (!token) return null;
  const staffId = token.split(".")[0];
  if (!staffId || staffId.length > 100) return null;
  const row = await queryOne<PinRow>(`SELECT ${PIN_COLS} FROM staff_profiles WHERE id = $1 AND user_id = $2`, [staffId, dataId]);
  if (!row || !row.active) return null;
  return checkStaffToken(dataId, token, row.pos_pin_hash) ? toPosStaff(row) : null;
}

export interface ManagerApproval {
  staff_id: string;
  pin: string;
}

const MANAGER_ROLES = new Set(["owner", "admin", "manager"]);

/** Pure: does this workspace role approve restricted POS actions without a PIN? */
export function roleIsManager(role: string | null | undefined): boolean {
  return Boolean(role) && MANAGER_ROLES.has(String(role));
}

/**
 * Who approved a restricted action: a POS manager who typed their PIN for this
 * action, the PIN-signed-in cashier when they are a POS manager, or (when no
 * cashier is signed in) the workspace member whose role is manager or above.
 * Throws PinError when none holds.
 */
export async function requireManager(dataId: string, actor: { userId: string | null; role?: string | null; staff?: PosStaff | null }, approval: ManagerApproval | null | undefined): Promise<{ by: string; kind: "role" | "pin" | "cashier" }> {
  if (approval) {
    const s = await verifyStaffPin(dataId, approval.staff_id, approval.pin, { requireManager: true });
    return { by: s.id, kind: "pin" };
  }
  // A cashier who signed in with a PIN is judged on their own flag: the device owner's role must not leak to them.
  if (actor.staff) {
    if (actor.staff.manager) return { by: actor.staff.id, kind: "cashier" };
    throw new PinError("not_manager", "A manager PIN is required");
  }
  if (roleIsManager(actor.role) && actor.userId) return { by: actor.userId, kind: "role" };
  throw new PinError("not_manager", "A manager PIN is required");
}
