import { createHash, randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { NO_POLICY, RECOVERY_GRANT_MS, STEP_UP_MS, type OrgTwoStepPolicy } from "./two-step-policy";

/** Server-side account state: sessions, second factor mirror, guess counter, recovery codes, org policy rows. */

const ms = (v: string | Date | null | undefined): number | null => (v ? new Date(v).getTime() : null);

function isMissingTable(err: unknown): boolean {
  const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
  return code === "42P01";
}

export interface SessionState {
  twoStepEnabled: boolean;
  known: boolean;
  revoked: boolean;
  lastSeenAt: number | null;
  recoveryUntil: number | null;
  stepUpUntil: number | null;
}

/**
 * State of one sign in. `null` when it cannot be read: callers then treat every grant as absent. Revocation is only an
 * extra check on top of the auth server's own, so an unreadable row does not sign people out.
 */
export async function loadSessionState(userId: string, sessionId: string | null): Promise<SessionState | null> {
  try {
    const r = await queryOne<{ enabled: string | null; session_id: string | null; last_seen_at: string | null; revoked_at: string | null; recovery_until: string | null; step_up_until: string | null }>(
      `SELECT (SELECT two_step_enabled_at FROM account_security WHERE user_id = $1) AS enabled,
              s.session_id, s.last_seen_at, s.revoked_at, s.recovery_until, s.step_up_until
         FROM (SELECT 1 AS one) x LEFT JOIN account_sessions s ON s.session_id = $2 AND s.user_id = $1`,
      [userId, sessionId ?? ""]
    );
    if (!r) return null;
    return {
      twoStepEnabled: Boolean(r.enabled),
      known: Boolean(r.session_id),
      revoked: Boolean(r.revoked_at),
      lastSeenAt: ms(r.last_seen_at),
      recoveryUntil: ms(r.recovery_until),
      stepUpUntil: ms(r.step_up_until),
    };
  } catch (err) {
    if (!isMissingTable(err)) console.error("[security] session state unavailable:", err instanceof Error ? err.message : err);
    return null;
  }
}

/** Keep the mirror of "has a second factor" in step with the auth server. */
export async function setTwoStepMirror(userId: string, enabled: boolean): Promise<void> {
  await query(
    `INSERT INTO account_security (user_id, two_step_enabled_at, failed_count, updated_at) VALUES ($1, $2, 0, NOW())
     ON CONFLICT (user_id) DO UPDATE SET two_step_enabled_at = CASE WHEN $2::timestamptz IS NULL THEN NULL ELSE COALESCE(account_security.two_step_enabled_at, $2::timestamptz) END, updated_at = NOW()`,
    [userId, enabled ? new Date().toISOString() : null]
  );
}

async function ensureSessionRow(userId: string, sessionId: string): Promise<void> {
  await query(`INSERT INTO account_sessions (session_id, user_id) VALUES ($1, $2) ON CONFLICT (session_id) DO NOTHING`, [sessionId, userId]);
}

export async function grantStepUp(userId: string, sessionId: string, now = Date.now()): Promise<void> {
  await ensureSessionRow(userId, sessionId);
  await query(`UPDATE account_sessions SET step_up_until = $3 WHERE session_id = $1 AND user_id = $2 AND revoked_at IS NULL`, [sessionId, userId, new Date(now + STEP_UP_MS).toISOString()]);
}

export async function grantRecovery(userId: string, sessionId: string, now = Date.now()): Promise<void> {
  await ensureSessionRow(userId, sessionId);
  await query(`UPDATE account_sessions SET recovery_until = $3 WHERE session_id = $1 AND user_id = $2 AND revoked_at IS NULL`, [sessionId, userId, new Date(now + RECOVERY_GRANT_MS).toISOString()]);
}

/** Dropping the second factor also drops every grant that stood in for it. */
export async function clearGrants(userId: string): Promise<void> {
  await query(`UPDATE account_sessions SET recovery_until = NULL, step_up_until = NULL WHERE user_id = $1`, [userId]);
}

/* ─── Guess counter (authenticator and recovery codes share it) ───────────── */

export const MAX_GUESSES = 6;
export const GUESS_WINDOW_MS = 15 * 60 * 1000;

/** Count a guess BEFORE checking it, so parallel guesses cannot beat the limit. False = locked. Database faults throw (closed). */
export async function takeGuess(userId: string, now = Date.now()): Promise<boolean> {
  const cutoff = new Date(now - GUESS_WINDOW_MS).toISOString();
  const nowIso = new Date(now).toISOString();
  return withRetry(async () => {
    await query(`INSERT INTO account_security (user_id, failed_count, updated_at) VALUES ($1, 0, NOW()) ON CONFLICT (user_id) DO NOTHING`, [userId]);
    const rows = await query<{ failed_count: number }>(
      `UPDATE account_security
          SET failed_count = CASE WHEN window_start IS NULL OR window_start <= $2 THEN 1 ELSE failed_count + 1 END,
              window_start = CASE WHEN window_start IS NULL OR window_start <= $2 THEN $3::timestamptz ELSE window_start END,
              updated_at = NOW()
        WHERE user_id = $1 AND (window_start IS NULL OR window_start <= $2 OR failed_count < $4)
        RETURNING failed_count`,
      [userId, cutoff, nowIso, MAX_GUESSES]
    );
    return rows.length > 0;
  });
}

export async function clearGuesses(userId: string): Promise<void> {
  await query(`UPDATE account_security SET failed_count = 0, window_start = NULL, updated_at = NOW() WHERE user_id = $1`, [userId]);
}

/* ─── Recovery codes ──────────────────────────────────────────────────────── */

export async function replaceRecoveryCodes(userId: string, hashes: string[]): Promise<void> {
  await withRetry(async () => {
    const keep = new Set(hashes);
    const old = await query<{ id: string; code_hash: string }>(`SELECT id, code_hash FROM account_recovery_codes WHERE user_id = $1`, [userId]);
    const gone = old.filter((r) => !keep.has(r.code_hash)).map((r) => r.id);
    if (gone.length) await query(`DELETE FROM account_recovery_codes WHERE user_id = $1 AND id = ANY($2::text[])`, [userId, gone]);
    for (const h of hashes) {
      await query(`INSERT INTO account_recovery_codes (id, user_id, code_hash) VALUES ($1, $2, $3) ON CONFLICT (user_id, code_hash) DO NOTHING`, [randomUUID(), userId, h]);
    }
  });
}

/** Spend a code. Exactly one caller can win. */
export async function spendRecoveryCode(userId: string, codeHash: string): Promise<boolean> {
  const rows = await withRetry(() => query<{ id: string }>(`UPDATE account_recovery_codes SET used_at = NOW() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL RETURNING id`, [userId, codeHash]));
  return rows.length === 1;
}

export async function recoveryCodesLeft(userId: string): Promise<number> {
  const r = await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM account_recovery_codes WHERE user_id = $1 AND used_at IS NULL`, [userId]);
  return Number(r?.n ?? 0);
}

/* ─── Org policy ──────────────────────────────────────────────────────────── */

/** Uncached. A missing table means no policy yet; any other fault throws so the rule is never skipped by accident. */
export async function loadOrgPolicy(dataId: string): Promise<OrgTwoStepPolicy> {
  try {
    const r = await queryOne<{ require_two_step: boolean; grace_until: string | null; accept_sso: boolean }>(
      `SELECT require_two_step, grace_until, accept_sso FROM org_security_policies WHERE user_id = $1`,
      [dataId]
    );
    if (!r || r.require_two_step !== true) return NO_POLICY;
    return { requireTwoStep: true, graceUntil: ms(r.grace_until), acceptSso: r.accept_sso === true };
  } catch (err) {
    if (isMissingTable(err)) return NO_POLICY;
    throw err;
  }
}

export async function saveOrgPolicy(dataId: string, p: { requireTwoStep: boolean; graceUntil: number | null; acceptSso: boolean }, actor: string): Promise<void> {
  await query(
    `INSERT INTO org_security_policies (user_id, require_two_step, grace_until, accept_sso, updated_by, updated_at) VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (user_id) DO UPDATE SET require_two_step = $2, grace_until = $3, accept_sso = $4, updated_by = $5, updated_at = NOW()`,
    [dataId, p.requireTwoStep, p.graceUntil ? new Date(p.graceUntil).toISOString() : null, p.acceptSso, actor]
  );
}

/** Workspaces this person belongs to that require two step (personal workspace included). */
export async function requiringOrgs(userId: string): Promise<Array<{ name: string }>> {
  return query<{ name: string }>(
    `SELECT DISTINCT o.name FROM organizations o
       JOIN org_security_policies p ON p.user_id = o.owner_user_id AND p.require_two_step = TRUE
       LEFT JOIN memberships m ON m.org_id = o.id AND m.user_id = $1 AND m.status = 'active'
      WHERE m.id IS NOT NULL OR o.owner_user_id = $1`,
    [userId]
  );
}

export function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}
