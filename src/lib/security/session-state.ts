import { createHash, randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { NO_POLICY, RECOVERY_GRANT_MS, STEP_UP_MS, type OrgTwoStepPolicy } from "./two-step-policy";

/** Server-side account state: sessions, second factor mirror, guess counter, recovery codes, org policy rows. */

const ms = (v: string | Date | null | undefined): number | null => (v ? new Date(v).getTime() : null);

export function isMissingTable(err: unknown): boolean {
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
  /** When this session proved the second factor through this app. The token's own `aal2` is not enough. */
  secondFactorAt: number | null;
  /** Authenticators added through this app. */
  factorIds: string[];
  /** "Sign out everywhere": sessions that began earlier are refused, except one. */
  signedOutBefore: number | null;
  signedOutExcept: string | null;
}

/**
 * State of one sign in. `null` when it cannot be read: callers then treat every grant as absent. Revocation is only an
 * extra check on top of the auth server's own, so an unreadable row does not sign people out.
 */
export async function loadSessionState(userId: string, sessionId: string | null): Promise<SessionState | null> {
  try {
    const r = await queryOne<{ enabled: string | null; session_id: string | null; last_seen_at: string | null; revoked_at: string | null; recovery_until: string | null; step_up_until: string | null; second_factor_at: string | null; factor_ids: string | null; signed_out_before: string | null; signed_out_except: string | null }>(
      `SELECT a.two_step_enabled_at AS enabled, a.signed_out_before, a.signed_out_except,
              (SELECT STRING_AGG(f.factor_id, ',') FROM account_factors f WHERE f.user_id = $1 AND f.status = 'active') AS factor_ids,
              s.session_id, s.last_seen_at, s.revoked_at, s.recovery_until, s.step_up_until, s.second_factor_at
         FROM (SELECT 1 AS one) x LEFT JOIN account_security a ON a.user_id = $1
              LEFT JOIN account_sessions s ON s.session_id = $2 AND s.user_id = $1`,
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
      secondFactorAt: ms(r.second_factor_at),
      factorIds: r.factor_ids ? r.factor_ids.split(",") : [],
      signedOutBefore: ms(r.signed_out_before),
      signedOutExcept: r.signed_out_except,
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
  await query(`UPDATE account_sessions SET recovery_until = NULL, step_up_until = NULL, second_factor_at = NULL WHERE user_id = $1`, [userId]);
}

/** The second factor was proved through this app, in this session. */
export async function recordSecondFactor(userId: string, sessionId: string): Promise<void> {
  await ensureSessionRow(userId, sessionId);
  await query(`UPDATE account_sessions SET second_factor_at = NOW() WHERE session_id = $1 AND user_id = $2 AND revoked_at IS NULL`, [sessionId, userId]);
}

/* ─── Authenticators added through this app ───────────────────────────────── */

export async function activeFactorIds(userId: string): Promise<Set<string>> {
  return new Set((await query<{ factor_id: string }>(`SELECT factor_id FROM account_factors WHERE user_id = $1 AND status = 'active'`, [userId])).map((r) => r.factor_id));
}

/** A set-up this app started (after a step up). Abandoned ones are forgotten. */
export async function noteFactorStarted(userId: string, factorId: string): Promise<void> {
  await query(`DELETE FROM account_factors WHERE user_id = $1 AND status = 'pending'`, [userId]);
  await query(`INSERT INTO account_factors (factor_id, user_id, status) VALUES ($1, $2, 'pending') ON CONFLICT (factor_id) DO NOTHING`, [factorId, userId]);
}

export async function factorStartedHere(userId: string, factorId: string): Promise<boolean> {
  return Boolean(await queryOne(`SELECT factor_id FROM account_factors WHERE factor_id = $1 AND user_id = $2`, [factorId, userId]));
}

export async function confirmFactor(userId: string, factorId: string): Promise<void> {
  const rows = await withRetry(() => query<{ factor_id: string }>(`UPDATE account_factors SET status = 'active', confirmed_at = COALESCE(confirmed_at, NOW()) WHERE factor_id = $1 AND user_id = $2 RETURNING factor_id`, [factorId, userId]));
  if (rows.length !== 1) throw new Error("the authenticator is not on record");
}

export async function forgetFactors(userId: string, factorId: string | null): Promise<void> {
  await query(`DELETE FROM account_factors WHERE user_id = $1 AND ($2::text IS NULL OR factor_id = $2)`, [userId, factorId]);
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

/** The policy columns of `org_security_policies`, also read by joins that fetch a workspace and its rule together. */
export interface OrgPolicyRow {
  require_two_step?: boolean | null;
  grace_until?: string | null;
  accept_sso?: boolean | null;
}

/** No row (or an outer join that found none) means the workspace asks for nothing. */
export function policyFromRow(r: OrgPolicyRow | null | undefined): OrgTwoStepPolicy {
  if (!r || r.require_two_step !== true) return NO_POLICY;
  return { requireTwoStep: true, graceUntil: ms(r.grace_until), acceptSso: r.accept_sso === true };
}

/** Uncached. A missing table means no policy yet; any other fault throws so the rule is never skipped by accident. */
export async function loadOrgPolicy(dataId: string): Promise<OrgTwoStepPolicy> {
  try {
    const r = await queryOne<OrgPolicyRow>(
      `SELECT require_two_step, grace_until, accept_sso FROM org_security_policies WHERE user_id = $1`,
      [dataId]
    );
    return policyFromRow(r);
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
