import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { accountErrorResponse, limit, readBody, requireAccount } from "@/lib/security/http";
import { requireStepUp } from "@/lib/security/step-up";
import { AccountError, removeFactor } from "@/lib/security/two-step";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ code: z.string().trim().regex(/^\d{6}$/, "Enter the 6 digit code.").optional() }).strict();

/** DELETE — remove an authenticator. Needs a current code, or a session that came in with a recovery code. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { user, security } = await requireAccount();
    const { id } = await params;
    await limit(`remove:${user.id}`, 20, 3_600_000);
    const body = await readBody(req, Body);
    const viaRecovery = security.hasFactor && security.aal !== "aal2";
    if (viaRecovery) await requireStepUp({ userId: user.id, orgId: "" }, "two_step_change");
    else if (!body.code) throw new AccountError("code_required", 400, "Enter a code from your authenticator to remove it.");
    await removeFactor(user, id, { code: body.code, sessionId: security.sessionId, viaRecovery });
    void recordAudit({ dataId: user.id, userId: user.id, email: user.email ?? null }, { action: "account.two_step_removed", entity: "account", entityId: user.id, after: { factor: id, recovery: viaRecovery }, req });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return accountErrorResponse(err, "account.two-step.remove");
  }
}
