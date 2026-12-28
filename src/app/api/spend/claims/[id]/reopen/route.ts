import { NextResponse, type NextRequest } from "next/server";
import { editableClaim } from "@/lib/spend/access";
import { idParam, spendContext, spendError } from "@/lib/spend/http";
import { getClaimDetail, reopenClaim } from "@/lib/spend/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/spend/claims/[id]/reopen — rejected claim back to draft so the claimant can fix and resubmit. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const s = await spendContext(req, { write: true });
  if (!s.ok) return s.res;
  try {
    const id = await idParam(ctx);
    await editableClaim(s.ctx.scope.dataId, id, s.ctx.viewer, { anyStatus: true });
    await reopenClaim(s.ctx.scope.dataId, id);
    return NextResponse.json({ claim: await getClaimDetail(s.ctx.scope.dataId, id, s.ctx.viewer) });
  } catch (err) {
    return spendError(err, "spend.claim.reopen");
  }
}
