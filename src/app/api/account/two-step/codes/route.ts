import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { accountErrorResponse, limit, requireAccount } from "@/lib/security/http";
import { requireStepUp } from "@/lib/security/step-up";
import { AccountError, regenerateCodes } from "@/lib/security/two-step";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST — replace all recovery codes. They are shown once. */
export async function POST(req: NextRequest) {
  try {
    const { user, security } = await requireAccount();
    if (!security.hasFactor) throw new AccountError("not_enabled", 409, "Turn on two step sign in first.");
    await limit(`codes:${user.id}`, 10, 86_400_000);
    await requireStepUp({ userId: user.id, orgId: "" }, "two_step_change");
    const codes = await regenerateCodes(user);
    void recordAudit({ dataId: user.id, userId: user.id, email: user.email ?? null }, { action: "account.recovery_codes_replaced", entity: "account", entityId: user.id, req });
    return NextResponse.json({ recovery_codes: codes }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return accountErrorResponse(err, "account.two-step.codes");
  }
}
