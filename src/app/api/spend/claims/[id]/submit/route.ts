import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { editableClaim } from "@/lib/spend/access";
import { idParam, spendContext, spendError } from "@/lib/spend/http";
import { getClaimDetail, submitClaim } from "@/lib/spend/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/spend/claims/[id]/submit — policy check (blocking findings → 400) and route to the first approver. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const s = await spendContext(req, { write: true });
  if (!s.ok) return s.res;
  try {
    const id = await idParam(ctx);
    await editableClaim(s.ctx.scope.dataId, id, s.ctx.viewer);
    const submitted = await submitClaim(s.ctx.scope.dataId, id, s.ctx.scope.userId);
    void recordAudit(s.ctx.scope, { action: "expense_claim.submit", entity: "expense_claim", entityId: id, after: { total_minor: submitted.total_minor, stage: submitted.approval_stage }, req }).catch(() => undefined);
    return NextResponse.json({ claim: await getClaimDetail(s.ctx.scope.dataId, id, s.ctx.viewer) });
  } catch (err) {
    return spendError(err, "spend.claim.submit");
  }
}
