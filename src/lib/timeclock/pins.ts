import { query, queryOne, withRetry } from "@/lib/dsql";
import { hashPin, isValidPin, PIN_LOCK_MS, PIN_MAX_FAILS, verifyPinHash } from "@/lib/pos/pins";
import { rateLimitAsync } from "@/lib/request-limits";
import { WorkforceError } from "@/lib/workforce/staff";

/**
 * Clock PINs (4 to 6 digits), separate from till PINs. A wrong guess is counted
 * BEFORE the hash is compared, so parallel guesses cannot get past the lockout.
 * Every failure looks the same to the caller: unknown person, no PIN, wrong
 * PIN and a locked PIN are not told apart on the shared screen.
 */

export async function setClockPin(dataId: string, staffId: string, pin: string | null, actor: string): Promise<{ has_pin: boolean }> {
  const staff = await queryOne<{ id: string }>(`SELECT id FROM staff_profiles WHERE user_id = $1 AND id = $2`, [dataId, staffId]);
  if (!staff) throw new WorkforceError(404, "Staff member not found");
  if (pin === null) {
    await query(`DELETE FROM time_clock_pins WHERE id = $1 AND user_id = $2`, [staffId, dataId]);
    return { has_pin: false };
  }
  if (!isValidPin(pin)) throw new WorkforceError(400, "A PIN is 4 to 6 digits");
  const hash = hashPin(pin);
  const rows = await query<{ id: string }>(
    `INSERT INTO time_clock_pins (id, user_id, pin_hash, set_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO UPDATE SET pin_hash = EXCLUDED.pin_hash, failed = 0, locked_until = NULL, set_by = EXCLUDED.set_by, updated_at = NOW() WHERE time_clock_pins.user_id = $2 RETURNING id`,
    [staffId, dataId, hash, actor]
  );
  if (rows.length === 0) throw new WorkforceError(404, "Staff member not found");
  return { has_pin: true };
}

export class ClockPinError extends WorkforceError {
  constructor(status: number, message: string) {
    super(status, message);
    this.name = "ClockPinError";
  }
}

const WRONG = "Wrong PIN. Try again, or ask your manager.";

export async function verifyClockPin(dataId: string, staffId: string, pin: string | null | undefined): Promise<void> {
  // Coarse limiter only: correct PINs count too (every kiosk request carries one). The five-guess lock below is the real guard.
  const rl = await rateLimitAsync(`clock:pin:${dataId}:${staffId}`, 60, 60_000);
  if (!rl.allowed) throw new ClockPinError(429, "Too many attempts. Wait a minute and try again.");
  if (!isValidPin(pin)) throw new ClockPinError(403, WRONG);
  const claimed = await withRetry(() =>
    query<{ pin_hash: string }>(
      `UPDATE time_clock_pins p SET failed = CASE WHEN p.failed + 1 >= $3 THEN 0 ELSE p.failed + 1 END,
              locked_until = CASE WHEN p.failed + 1 >= $3 THEN $4::timestamptz ELSE NULL END
        WHERE p.id = $1 AND p.user_id = $2 AND (p.locked_until IS NULL OR p.locked_until <= NOW())
          AND EXISTS (SELECT 1 FROM staff_profiles s WHERE s.id = p.id AND s.user_id = p.user_id AND s.active = TRUE)
        RETURNING p.pin_hash`,
      [staffId, dataId, PIN_MAX_FAILS, new Date(Date.now() + PIN_LOCK_MS).toISOString()]
    )
  );
  if (!claimed[0] || !verifyPinHash(pin, claimed[0].pin_hash)) throw new ClockPinError(403, WRONG);
  await query(`UPDATE time_clock_pins SET failed = 0, locked_until = NULL WHERE id = $1 AND user_id = $2`, [staffId, dataId]);
}

export interface PinStatus {
  staff_id: string;
  name: string;
  role_title: string | null;
  has_pin: boolean;
  locked: boolean;
}

export async function listPinStatus(dataId: string): Promise<PinStatus[]> {
  const rows = await query<{ id: string; display_name: string; role_title: string | null; pin_id: string | null; locked_until: string | Date | null }>(
    `SELECT s.id, s.display_name, s.role_title, p.id AS pin_id, p.locked_until FROM staff_profiles s LEFT JOIN time_clock_pins p ON p.id = s.id AND p.user_id = s.user_id
      WHERE s.user_id = $1 AND s.active = TRUE ORDER BY s.display_name ASC LIMIT 500`,
    [dataId]
  );
  return rows.map((r) => ({ staff_id: r.id, name: r.display_name, role_title: r.role_title, has_pin: Boolean(r.pin_id), locked: Boolean(r.locked_until && new Date(r.locked_until).getTime() > Date.now()) }));
}
