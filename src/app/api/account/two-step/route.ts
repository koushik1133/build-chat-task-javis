import { NextResponse } from "next/server";
import { adminKeyStatus } from "@/lib/security/admin-auth";
import { accountErrorResponse, requireAccount } from "@/lib/security/http";
import { listFactors } from "@/lib/security/two-step";
import { recoveryCodesLeft, requiringOrgs } from "@/lib/security/session-state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET — my two step sign in: authenticators, recovery codes left, workspaces that require it. */
export async function GET() {
  try {
    const { user, security } = await requireAccount();
    const [factors, left, orgs] = await Promise.all([listFactors(user.id), recoveryCodesLeft(user.id), requiringOrgs(user.id)]);
    return NextResponse.json(
      { enabled: factors.length > 0, factors, recovery_codes_left: left, required_by: orgs.map((o) => o.name), via_recovery: security.hasFactor && security.aal !== "aal2", can_remove_lost: adminKeyStatus().ok },
      { headers: { "cache-control": "no-store" } }
    );
  } catch (err) {
    return accountErrorResponse(err, "account.two-step.GET");
  }
}
