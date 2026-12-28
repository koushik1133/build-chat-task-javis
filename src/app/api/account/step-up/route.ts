import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { accountErrorResponse, limit, readBody, requireAccount } from "@/lib/security/http";
import { grantStepUp } from "@/lib/security/session-state";
import { redeemEmailCode } from "@/lib/security/step-up";
import { AccountError, LOCKED, redeemRecoveryCode as spendCode, verifyPassword, verifyTotp } from "@/lib/security/two-step";
import { stepUpMethods } from "@/lib/security/two-step-policy";
import { takeGuess, clearGuesses } from "@/lib/security/session-state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function maskEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const [name, host] = email.split("@");
  return `${name.slice(0, 1)}•••@${host ?? ""}`;
}

/** GET — how this person can confirm it is them. */
export async function GET() {
  try {
    const { user, security } = await requireAccount();
    return NextResponse.json({ methods: stepUpMethods({ hasFactor: security.hasFactor, hasPassword: Boolean(user.email) }), email: maskEmail(user.email) });
  } catch (err) {
    return accountErrorResponse(err, "account.step-up.GET");
  }
}

const Body = z.object({ method: z.enum(["totp", "recovery_code", "password", "email_code"]), value: z.string().min(1).max(128) }).strict();

/** POST — confirm it is you. Opens dangerous actions for this session for ten minutes. */
export async function POST(req: NextRequest) {
  try {
    const { user, security } = await requireAccount();
    await limit(`step-up:${user.id}`, 30, 3_600_000);
    const body = await readBody(req, Body);
    if (!security.sessionId) throw new AccountError("no_session", 401, "Sign in again.");
    // A weaker proof must not stand in for the second factor.
    if (!stepUpMethods({ hasFactor: security.hasFactor, hasPassword: Boolean(user.email) }).includes(body.method)) throw new AccountError("method_not_allowed", 400, "Use your authenticator or a recovery code.");
    if (body.method === "totp") await verifyTotp(user.id, security.sessionId, body.value.replace(/\s+/g, ""));
    else if (body.method === "recovery_code") await spendCode(user, security.sessionId, body.value, false);
    else if (body.method === "password") await verifyPassword(user, body.value);
    else {
      if (!(await takeGuess(user.id))) throw LOCKED();
      if (!(await redeemEmailCode(user.id, security.sessionId, body.value))) throw new AccountError("wrong_code", 400, "That code is not right or has expired.");
      await clearGuesses(user.id);
    }
    await grantStepUp(user.id, security.sessionId);
    void recordAudit({ dataId: user.id, userId: user.id, email: user.email ?? null }, { action: "account.step_up", entity: "account", entityId: user.id, after: { method: body.method }, req });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return accountErrorResponse(err, "account.step-up.POST");
  }
}
