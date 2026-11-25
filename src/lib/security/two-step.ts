import { createClient as createSupabaseClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { adminKeyStatus, requireAdminAuth } from "./admin-auth";
import { revokeAllSessions } from "./devices";
import { sendSecurityEmail } from "./emails";
import { generateRecoveryCodes, hashRecoveryCode, normaliseRecoveryCode } from "./recovery-codes";
import { activeFactorIds, clearGrants, clearGuesses, confirmFactor, factorStartedHere, forgetFactors, grantRecovery, grantStepUp, noteFactorStarted, recordSecondFactor, recoveryCodesLeft, replaceRecoveryCodes, requiringOrgs, setTwoStepMirror, spendRecoveryCode, takeGuess } from "./session-state";

/** Two step sign in on top of Supabase MFA (TOTP). Every code check is counted before it runs. */

export class AccountError extends Error {
  constructor(public readonly code: string, public readonly status: number, message: string) {
    super(message);
    this.name = "AccountError";
  }
}

const WRONG_CODE = () => new AccountError("wrong_code", 400, "That code is not right. Check it and try again.");
export const LOCKED = () => new AccountError("too_many_attempts", 429, "Too many attempts. Wait 15 minutes and try again.");

/** Minimal shape of a factor (the SDK's own type varies by version). */
export interface FactorView { id: string; name: string; created_at: string }

type Auth = Pick<SupabaseClient["auth"], "mfa">;

/** Authenticators that were added through this app. One enrolled straight at the auth server counts for nothing here. */
async function verifiedTotp(auth: Auth, userId: string): Promise<FactorView[]> {
  const [{ data, error }, ours] = await Promise.all([auth.mfa.listFactors(), activeFactorIds(userId)]);
  if (error) throw new AccountError("auth_unavailable", 503, "Sign in security is temporarily unavailable. Please try again.");
  return (data?.totp ?? []).filter((f) => ours.has(f.id)).map((f) => ({ id: f.id, name: f.friendly_name ?? "Authenticator", created_at: f.created_at }));
}

export async function listFactors(userId: string): Promise<FactorView[]> {
  return verifiedTotp((await createClient()).auth, userId);
}

/** Start enrolment: returns the QR image and the key to type by hand. Unfinished attempts are discarded first. */
export async function startEnrolment(userId: string, name: string): Promise<{ factorId: string; qr: string; secret: string; uri: string }> {
  const { auth } = await createClient();
  const [{ data: list }, ours] = await Promise.all([auth.mfa.listFactors(), activeFactorIds(userId)]);
  for (const f of list?.all ?? []) {
    if (ours.has(f.id)) continue;
    const { error } = await auth.mfa.unenroll({ factorId: f.id });
    // A stranger's verified factor would also stop the owner from adding their own (the auth server wants it first).
    if (error && adminKeyStatus().ok) await requireAdminAuth().mfa.deleteFactor({ id: f.id, userId });
  }
  const { data, error } = await auth.mfa.enroll({ factorType: "totp", friendlyName: `${name.trim().slice(0, 40) || "Authenticator"} ${Date.now().toString(36)}` });
  if (error || !data || data.type !== "totp") throw new AccountError("enrol_failed", 503, error?.message && /aal2/i.test(error.message) ? "Finish two step sign in before adding another authenticator." : "Could not start the set-up. Please try again.");
  await noteFactorStarted(userId, data.id);
  return { factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret, uri: data.totp.uri };
}

/** Finish enrolment. The first authenticator also creates recovery codes, which are shown this one time. */
export async function finishEnrolment(user: User, sessionId: string | null, factorId: string, code: string): Promise<{ recoveryCodes: string[] | null }> {
  if (!(await takeGuess(user.id))) throw LOCKED();
  if (!(await factorStartedHere(user.id, factorId))) throw new AccountError("not_found", 404, "Start the set-up again.");
  const { auth } = await createClient();
  const first = (await verifiedTotp(auth, user.id)).length === 0;
  const { error } = await auth.mfa.challengeAndVerify({ factorId, code });
  if (error) throw WRONG_CODE();
  await confirmFactor(user.id, factorId);
  await clearGuesses(user.id);
  await setTwoStepMirror(user.id, true);
  if (sessionId) {
    await recordSecondFactor(user.id, sessionId);
    await grantStepUp(user.id, sessionId);
  }
  let recoveryCodes: string[] | null = null;
  // Codes left over from an earlier set-up must not open the new one.
  if (first || (await recoveryCodesLeft(user.id)) === 0) {
    recoveryCodes = generateRecoveryCodes();
    await replaceRecoveryCodes(user.id, recoveryCodes.map((c) => hashRecoveryCode(user.id, c)));
  }
  if (user.email) await sendSecurityEmail(user.id, user.email, "twoStepOn");
  return { recoveryCodes };
}

/** Check an authenticator code against any of the person's authenticators. Upgrades the session to the second level. */
export async function verifyTotp(userId: string, sessionId: string | null, code: string): Promise<void> {
  if (!sessionId) throw new AccountError("no_session", 401, "Sign in again.");
  if (!(await takeGuess(userId))) throw LOCKED();
  const { auth } = await createClient();
  const factors = await verifiedTotp(auth, userId);
  for (const f of factors.slice(0, 5)) {
    const { error } = await auth.mfa.challengeAndVerify({ factorId: f.id, code });
    if (!error) {
      await clearGuesses(userId);
      await recordSecondFactor(userId, sessionId);
      return;
    }
  }
  throw WRONG_CODE();
}

/** Spend a recovery code. `signIn` lets this one session in for twelve hours. */
export async function redeemRecoveryCode(user: User, sessionId: string | null, code: string, signIn: boolean): Promise<{ left: number }> {
  if (!sessionId) throw new AccountError("no_session", 401, "Sign in again.");
  if (!(await takeGuess(user.id))) throw LOCKED();
  if (!normaliseRecoveryCode(code) || !(await spendRecoveryCode(user.id, hashRecoveryCode(user.id, code)))) throw WRONG_CODE();
  await clearGuesses(user.id);
  if (signIn) await grantRecovery(user.id, sessionId);
  await grantStepUp(user.id, sessionId);
  const left = await recoveryCodesLeft(user.id);
  if (user.email) await sendSecurityEmail(user.id, user.email, "recoveryUsed", { left: String(left) });
  return { left };
}

export async function regenerateCodes(user: User): Promise<string[]> {
  const codes = generateRecoveryCodes();
  await replaceRecoveryCodes(user.id, codes.map((c) => hashRecoveryCode(user.id, c)));
  if (user.email) await sendSecurityEmail(user.id, user.email, "codesReplaced");
  return codes;
}

/** Nothing that stood in for the factor may outlive it. */
async function factorGone(userId: string, remaining: number): Promise<void> {
  if (remaining > 0) return;
  await forgetFactors(userId, null);
  await setTwoStepMirror(userId, false);
  await replaceRecoveryCodes(userId, []);
  await clearGrants(userId);
}

/**
 * Remove an authenticator. With a working authenticator the code is checked again right now. A session that came in with
 * a recovery code needs the server's admin key, because the auth server will not let it remove a factor itself.
 */
export async function removeFactor(user: User, factorId: string, input: { code?: string; sessionId: string | null; viaRecovery: boolean }): Promise<void> {
  const { auth } = await createClient();
  const factors = await verifiedTotp(auth, user.id);
  if (!factors.some((f) => f.id === factorId)) throw new AccountError("not_found", 404, "That authenticator is not on your account.");
  // Someone who lost the device replaces it, so they may go through zero even when a workspace requires two step: its
  // policy then holds them at the set-up screen.
  if (factors.length === 1 && !input.viaRecovery) {
    const orgs = await requiringOrgs(user.id);
    if (orgs.length) throw new AccountError("policy_requires_two_step", 409, `${orgs[0].name} requires two step sign in. Add another authenticator before removing this one.`);
  }
  if (input.viaRecovery) {
    const admin = requireAdminAuth();
    const { error } = await admin.mfa.deleteFactor({ id: factorId, userId: user.id });
    if (error) throw new AccountError("remove_failed", 503, "Could not remove the authenticator. Please try again.");
  } else {
    await verifyTotp(user.id, input.sessionId, input.code ?? "");
    const { error } = await auth.mfa.unenroll({ factorId });
    if (error) throw new AccountError("remove_failed", 503, "Could not remove the authenticator. Please try again.");
  }
  await forgetFactors(user.id, factorId);
  await factorGone(user.id, factors.length - 1);
  if (user.email) await sendSecurityEmail(user.id, user.email, "twoStepOff");
}

/** The last authenticator disappeared at the auth server, not through this app: say so and drop what stood in for it. */
export async function factorVanished(user: { id: string; email?: string | null }): Promise<void> {
  await setTwoStepMirror(user.id, false);
  await clearGrants(user.id);
  if (user.email) await sendSecurityEmail(user.id, user.email, "twoStepOff");
}

/** Remove every factor of a member and sign them out. Throws AdminKeyError before anything changes when the key is unusable. */
export async function adminResetFactors(memberUserId: string): Promise<number> {
  const admin = requireAdminAuth();
  const { data, error } = await admin.mfa.listFactors({ userId: memberUserId });
  if (error || !data) throw new AccountError("reset_failed", 503, "The sign in service refused the reset. Nothing was changed.");
  for (const f of data.factors) {
    const r = await admin.mfa.deleteFactor({ id: f.id, userId: memberUserId });
    if (r.error) throw new AccountError("reset_failed", 503, "The sign in service refused part of the reset. Please try again.");
  }
  await factorGone(memberUserId, 0);
  await revokeAllSessions(memberUserId, null);
  return data.factors.length;
}

/** Check the account password without touching the current session's cookies. */
export async function verifyPassword(user: User, password: string): Promise<void> {
  if (!user.email) throw WRONG_CODE();
  if (!(await takeGuess(user.id))) throw LOCKED();
  const probe = createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "", process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? "", {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
  const { data, error } = await probe.auth.signInWithPassword({ email: user.email, password });
  if (error || data.user?.id !== user.id) throw new AccountError("wrong_password", 400, "That password is not right.");
  await probe.auth.signOut({ scope: "local" }).catch(() => undefined);
  await clearGuesses(user.id);
}
