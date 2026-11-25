import { NextResponse } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { adminKeyStatus } from "@/lib/security/admin-auth";
import { accountErrorResponse } from "@/lib/security/http";
import { listMemberSecurity } from "@/lib/security/reset";
import { AccountError } from "@/lib/security/two-step";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET — who in this workspace has two step sign in, and who asked for a reset (owner or admin). */
export async function GET() {
  try {
    const scope = await requireScope({ area: "team", edit: true });
    if (scope.role !== "owner" && scope.role !== "admin") throw new AccountError("forbidden", 403, "Only an owner or admin can see this.");
    const key = adminKeyStatus();
    return NextResponse.json({ members: await listMemberSecurity(scope.orgId, scope.dataId), reset_available: key.ok, reset_problem: key.detail, can_transfer: scope.role === "owner" && scope.dataId === scope.orgId });
  } catch (err) {
    return accountErrorResponse(err, "team.two-step.GET");
  }
}
