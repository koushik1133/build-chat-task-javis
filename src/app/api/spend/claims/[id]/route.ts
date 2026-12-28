import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { editableClaim } from "@/lib/spend/access";
import { idParam, spendContext, spendError } from "@/lib/spend/http";
import { deleteClaim, getClaimDetail, updateClaim } from "@/lib/spend/store";
import { ClaimPatchSchema } from "@/lib/spend/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/spend/claims/[id] — claim with items, policy flags, approval trail and the caller's rights. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const s = await spendContext(req);
  if (!s.ok) return s.res;
  try {
    const claim = await getClaimDetail(s.ctx.scope.dataId, await idParam(ctx), s.ctx.viewer);
    return claim ? NextResponse.json({ claim }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return spendError(err, "spend.claim.GET");
  }
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const s = await spendContext(req, { write: true });
  if (!s.ok) return s.res;
  const body = await parseBody(req, ClaimPatchSchema, 16_384);
  if (!body.ok) return body.res;
  try {
    const id = await idParam(ctx);
    await editableClaim(s.ctx.scope.dataId, id, s.ctx.viewer);
    const claim = await updateClaim(s.ctx.scope.dataId, id, body.data);
    return NextResponse.json({ claim });
  } catch (err) {
    return spendError(err, "spend.claim.PATCH");
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const s = await spendContext(req, { write: true });
  if (!s.ok) return s.res;
  try {
    const id = await idParam(ctx);
    await editableClaim(s.ctx.scope.dataId, id, s.ctx.viewer);
    const ok = await deleteClaim(s.ctx.scope.dataId, id);
    if (ok) void recordAudit(s.ctx.scope, { action: "expense_claim.delete", entity: "expense_claim", entityId: id, req }).catch(() => undefined);
    return ok ? new NextResponse(null, { status: 204 }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return spendError(err, "spend.claim.DELETE");
  }
}
