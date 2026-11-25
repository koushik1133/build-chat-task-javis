import { createHmac, randomInt, timingSafeEqual } from "crypto";
import { NextResponse } from "next/server";
import { query, withRetry } from "@/lib/dsql";
import { getSessionSecurity } from "@/lib/supabase/server";
import { stepUpSatisfied } from "./two-step-policy";

/** Dangerous actions that need a fresh proof of identity from the person at the keyboard. */
export type StepUpAction =
  | "owner_transfer"
  | "api_key_create"
  | "bank_details"
  | "export_all"
  | "security_policy"
  | "two_step_change"
  | "member_reset";

export class StepUpRequiredError extends Error {
  constructor(public readonly action: StepUpAction) {
    super("Confirm it is you to continue.");
    this.name = "StepUpRequiredError";
  }
}

/**
 * Throws unless this session proved who it is in the last ten minutes (the second factor when the account has one,
 * otherwise a sign in, password or emailed code). Fails closed when the session cannot be read. API keys and cron never
 * reach the routes that call this.
 */
export async function requireStepUp(scope: { userId: string; orgId: string }, action: StepUpAction): Promise<void> {
  const s = await getSessionSecurity().catch(() => null);
  if (!s || s.userId !== scope.userId || !s.sessionId || !stepUpSatisfied(s)) throw new StepUpRequiredError(action);
}

export function stepUpErrorResponse(err: unknown): NextResponse | null {
  if (!(err instanceof StepUpRequiredError)) return null;
  return NextResponse.json({ error: "step_up_required", code: "step_up_required", action: err.action, detail: err.message }, { status: 403, headers: { "cache-control": "no-store" } });
}

/* ─── Emailed codes ───────────────────────────────────────────────────────── */

const CODE_TTL_MS = 10 * 60 * 1000;
const CODE_ATTEMPTS = 5;

function hashCode(sessionId: string, code: string): string {
  return createHmac("sha256", process.env.CREDENTIAL_ENCRYPTION_KEY ?? "").update(`step-up:${sessionId}:${code}`).digest("hex");
}

/** A new code replaces the previous one for this session. */
export async function createEmailCode(userId: string, sessionId: string, now = Date.now()): Promise<string> {
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await query(
    `INSERT INTO account_step_up_codes (session_id, user_id, code_hash, attempts, expires_at, used_at, created_at) VALUES ($1, $2, $3, 0, $4, NULL, NOW())
     ON CONFLICT (session_id) DO UPDATE SET user_id = $2, code_hash = $3, attempts = 0, expires_at = $4, used_at = NULL, created_at = NOW()`,
    [sessionId, userId, hashCode(sessionId, code), new Date(now + CODE_TTL_MS).toISOString()]
  );
  return code;
}

/** Counts the attempt first; a code works once. */
export async function redeemEmailCode(userId: string, sessionId: string, code: string): Promise<boolean> {
  const rows = await withRetry(() =>
    query<{ code_hash: string }>(
      `UPDATE account_step_up_codes SET attempts = attempts + 1 WHERE session_id = $1 AND user_id = $2 AND used_at IS NULL AND attempts < $3 AND expires_at > NOW() RETURNING code_hash`,
      [sessionId, userId, CODE_ATTEMPTS]
    )
  );
  if (rows.length !== 1) return false;
  const expected = rows[0].code_hash;
  const given = hashCode(sessionId, code.trim());
  if (expected.length !== given.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(given))) return false;
  const done = await withRetry(() =>
    query<{ session_id: string }>(`UPDATE account_step_up_codes SET used_at = NOW() WHERE session_id = $1 AND user_id = $2 AND code_hash = $3 AND used_at IS NULL RETURNING session_id`, [sessionId, userId, expected])
  );
  return done.length === 1;
}
