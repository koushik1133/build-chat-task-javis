import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { accountErrorResponse, limit } from "@/lib/security/http";
import { adminReset } from "@/lib/security/reset";
import { requireStepUp } from "@/lib/security/step-up";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST — remove a member's authenticator after they asked for it. Audited; the member is emailed and signed out. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "team", edit: true });
    const { id } = await params;
    await limit(`member-reset:${scope.userId}`, 10, 3_600_000);
    await requireStepUp(scope, "member_reset");
    const r = await adminReset(scope, id);
    await recordAudit(scope, { action: "security.member_two_step_reset", entity: "member", entityId: r.memberUserId, after: { removed: r.removed }, req });
    return NextResponse.json({ ok: true, removed: r.removed });
  } catch (err) {
    return accountErrorResponse(err, "team.reset-two-step");
  }
}
