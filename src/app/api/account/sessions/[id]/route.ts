import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { publicSessionId, revokeSession } from "@/lib/security/devices";
import { accountErrorResponse, requireAccount } from "@/lib/security/http";
import { AccountError } from "@/lib/security/two-step";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** DELETE — sign one other device out. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { user, security } = await requireAccount();
    const { id } = await params;
    if (!/^[a-f0-9]{32}$/.test(id)) throw new AccountError("not_found", 404, "That sign in is no longer active.");
    if (security.sessionId && publicSessionId(security.sessionId) === id) throw new AccountError("current", 409, "Use sign out for this device.");
    if (!(await revokeSession(user.id, id))) throw new AccountError("not_found", 404, "That sign in is no longer active.");
    void recordAudit({ dataId: user.id, userId: user.id, email: user.email ?? null }, { action: "account.session_revoked", entity: "account", entityId: user.id, req });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return accountErrorResponse(err, "account.sessions.DELETE");
  }
}
