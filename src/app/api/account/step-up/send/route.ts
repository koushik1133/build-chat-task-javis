import { NextResponse } from "next/server";
import { accountErrorResponse, limit, requireAccount } from "@/lib/security/http";
import { sendCodeEmail } from "@/lib/security/emails";
import { createEmailCode } from "@/lib/security/step-up";
import { AccountError } from "@/lib/security/two-step";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST — email a confirmation code to the account's own address. Not offered when a second factor exists. */
export async function POST() {
  try {
    const { user, security } = await requireAccount();
    if (security.hasFactor) throw new AccountError("method_not_allowed", 400, "Use your authenticator or a recovery code.");
    if (!user.email || !security.sessionId) throw new AccountError("no_email", 400, "Your account has no email address.");
    await limit(`step-up-send:${user.id}`, 5, 3_600_000);
    const code = await createEmailCode(user.id, security.sessionId);
    if (!(await sendCodeEmail(user.id, user.email, code))) throw new AccountError("email_unavailable", 503, "The server cannot send email right now, so a code could not be sent.");
    return NextResponse.json({ ok: true });
  } catch (err) {
    return accountErrorResponse(err, "account.step-up.send");
  }
}
