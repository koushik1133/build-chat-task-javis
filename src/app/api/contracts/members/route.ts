import { NextResponse } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { contractErrorResponse } from "@/lib/contracts/http";
import { listWorkspaceMembers } from "@/lib/contracts/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/contracts/members — owner / approver picker (ids, emails, roles only). */
export async function GET() {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    return NextResponse.json({ me: scope.userId, role: scope.role, members: await listWorkspaceMembers(scope.dataId) });
  } catch (err) {
    return contractErrorResponse(err, "contracts.members.GET");
  }
}
