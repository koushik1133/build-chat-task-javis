/** Two step sign in rules. Pure: no database, no Supabase. */

export const TWO_STEP_PATH = "/auth/two-step";
export const TWO_STEP_SETUP_PATH = "/auth/two-step/setup";
/** Marks a session that was let in with a recovery code, so the middleware does not bounce it. Grants nothing by itself. */
export const RECOVERY_COOKIE = "kh_2s";
export const RECOVERY_GRANT_MS = 12 * 60 * 60 * 1000;
export const STEP_UP_MS = 10 * 60 * 1000;
export const MAX_GRACE_DAYS = 90;

export interface SessionFacts {
  /** The account has at least one verified second factor. */
  hasFactor: boolean;
  aal: "aal1" | "aal2";
  /** End of a recovery-code grant for this session, epoch ms. */
  recoveryUntil: number | null;
  viaSso: boolean;
}

export interface OrgTwoStepPolicy {
  requireTwoStep: boolean;
  /** People without two step may still enter until then. null = no grace. */
  graceUntil: number | null;
  /** A sign in through the workspace's identity provider counts. */
  acceptSso: boolean;
}

export const NO_POLICY: OrgTwoStepPolicy = { requireTwoStep: false, graceUntil: null, acceptSso: false };

export type TwoStepCode = "two_step_required" | "two_step_setup_required";

/** Thrown when a signed-in session still owes the second step. */
export class TwoStepError extends Error {
  constructor(public readonly code: TwoStepCode) {
    super(
      code === "two_step_required"
        ? "Finish signing in with your authenticator code or a recovery code."
        : "This workspace requires two step sign in. Set it up to continue."
    );
    this.name = "TwoStepError";
  }
  get url(): string {
    return this.code === "two_step_required" ? TWO_STEP_PATH : TWO_STEP_SETUP_PATH;
  }
}

const recovered = (f: SessionFacts, now: number) => f.recoveryUntil !== null && f.recoveryUntil > now;

/** An account with a second factor must use it in every session, whatever the workspace policy says. */
export function challengeNeeded(f: SessionFacts, now = Date.now()): boolean {
  return f.hasFactor && f.aal !== "aal2" && !recovered(f, now);
}

export type PolicyOutcome = "ok" | "grace" | "setup_required" | "challenge_required";

/** What a workspace policy means for this session. Anything unclear counts as not satisfied. */
export function policyOutcome(policy: OrgTwoStepPolicy, f: SessionFacts, now = Date.now()): PolicyOutcome {
  if (challengeNeeded(f, now)) return "challenge_required";
  if (!policy.requireTwoStep) return "ok";
  if (f.hasFactor) return "ok";
  if (policy.acceptSso && f.viaSso) return "ok";
  if (policy.graceUntil !== null && policy.graceUntil > now) return "grace";
  return "setup_required";
}

/** Whole days left before the grace date, never negative. */
export function graceDaysLeft(policy: OrgTwoStepPolicy, now = Date.now()): number | null {
  if (!policy.requireTwoStep || policy.graceUntil === null) return null;
  return Math.max(0, Math.ceil((policy.graceUntil - now) / 86_400_000));
}

export interface PolicyChange {
  requireTwoStep: boolean;
  graceUntil: number | null;
  acceptSso: boolean;
}

/** null = allowed, otherwise an error code. */
export function validatePolicyChange(next: PolicyChange, actor: { hasFactor: boolean }, now = Date.now()): "enable_yours_first" | "grace_too_long" | null {
  if (!next.requireTwoStep) return null;
  if (!actor.hasFactor) return "enable_yours_first";
  if (next.graceUntil !== null && next.graceUntil > now + MAX_GRACE_DAYS * 86_400_000) return "grace_too_long";
  return null;
}

export type ResetRefusal = "self" | "owner" | "above_role" | "no_request";

/** May `actor` reset `target`'s second factor? The member must have asked: an admin alone can never do it. */
export function resetRefusal(input: {
  actorUserId: string;
  actorRole: string;
  targetUserId: string;
  targetRole: string;
  hasLiveRequest: boolean;
}): ResetRefusal | null {
  if (input.actorUserId === input.targetUserId) return "self";
  if (input.targetRole === "owner") return "owner";
  if (input.actorRole !== "owner" && !(input.actorRole === "admin" && input.targetRole !== "admin")) return "above_role";
  if (!input.hasLiveRequest) return "no_request";
  return null;
}

/* ─── Step up ─────────────────────────────────────────────────────────────── */

export type StepUpMethod = "totp" | "recovery_code" | "password" | "email_code";

/** With a second factor only the second factor counts: a password alone must not unlock dangerous actions. */
export function stepUpMethods(f: { hasFactor: boolean; hasPassword: boolean }): StepUpMethod[] {
  if (f.hasFactor) return ["totp", "recovery_code"];
  return f.hasPassword ? ["password", "email_code"] : ["email_code"];
}

/** Is a fresh enough proof already part of this session? */
export function stepUpSatisfied(
  f: { hasFactor: boolean; lastAuthAt: number | null; lastSecondFactorAt: number | null; stepUpUntil: number | null },
  now = Date.now()
): boolean {
  if (f.stepUpUntil !== null && f.stepUpUntil > now) return true;
  const proof = f.hasFactor ? f.lastSecondFactorAt : f.lastAuthAt;
  return proof !== null && proof <= now + 60_000 && now - proof < STEP_UP_MS;
}
