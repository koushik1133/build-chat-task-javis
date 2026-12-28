import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { decideApproval, listApprovalSteps } from "@/lib/contracts/approvals";
import { contractErrorResponse } from "@/lib/contracts/http";
import { ApprovalDecisionSchema } from "@/lib/contracts/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET — every approval step (all rounds). */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    const { id } = await ctx.params;
    return NextResponse.json({ steps: await listApprovalSteps(scope.dataId, id) });
  } catch (err) {
    return contractErrorResponse(err, "contracts.approvals.GET");
  }
}

/** POST { decision: approved|rejected, comment } — decide the pending step (assigned approver, or the owner as an override). */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    const { id } = await ctx.params;
    const body = await parseBody(req, ApprovalDecisionSchema, 8_192);
    if (!body.ok) return body.res;
    return NextResponse.json(await decideApproval(scope.dataId, id, { userId: scope.userId, role: scope.role }, body.data));
  } catch (err) {
    return contractErrorResponse(err, "contracts.approvals.POST");
  }
}
