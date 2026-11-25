import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { revokeAllSessions } from "@/lib/security/devices";
import { sendSecurityEmail } from "@/lib/security/emails";
import { accountErrorResponse, limit, requireAccount } from "@/lib/security/http";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST — sign out on every other device. This one stays signed in. */
export async function POST(req: NextRequest) {
  try {
    const { user, security } = await requireAccount();
    await limit(`sign-out-all:${user.id}`, 20, 3_600_000);
    // Our own refusal list first: it works even when the auth server cannot be reached.
    const signedOut = await revokeAllSessions(user.id, security.sessionId);
    const supabase = await createClient();
    const { error } = await supabase.auth.signOut({ scope: "others" });
    if (error) console.error("[account] auth server sign-out of other sessions failed:", error.message);
    void recordAudit({ dataId: user.id, userId: user.id, email: user.email ?? null }, { action: "account.signed_out_everywhere", entity: "account", entityId: user.id, after: { signedOut }, req });
    if (user.email) await sendSecurityEmail(user.id, user.email, "signedOutAll");
    return NextResponse.json({ ok: true, signed_out: signedOut, complete: !error });
  } catch (err) {
    return accountErrorResponse(err, "account.sessions.sign-out-everywhere");
  }
}
