import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { viewableClaim } from "@/lib/spend/access";
import { idParam, spendContext, spendError } from "@/lib/spend/http";
import { decideClaim, getClaimDetail } from "@/lib/spend/store";
import { DecisionInputSchema } from "@/lib/spend/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/spend/claims/[id]/decide — {decision: approve|reject, comment?, rejected_items?: [{id, reason}]}
 * Approve with rejected_items = partial approval. The final approval posts finance expenses.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const s = await spendContext(req, { write: true });
  if (!s.ok) return s.res;
  const body = await parseBody(req, DecisionInputSchema, 64_000);
  if (!body.ok) return body.res;
  try {
    const id = await idParam(ctx);
    await viewableClaim(s.ctx.scope.dataId, id, s.ctx.viewer);
    const out = await decideClaim(s.ctx.scope.dataId, id, body.data, s.ctx.viewer);
    void recordAudit(s.ctx.scope, {
      action: `expense_claim.${out.result}`,
      entity: "expense_claim",
      entityId: id,
      after: { decision: body.data.decision, rejected_items: body.data.rejected_items.map((r) => r.id), approved_minor: out.claim.approved_minor, expenses_created: out.expenses_created },
      req,
    }).catch(() => undefined);
    return NextResponse.json({ result: out.result, expenses_created: out.expenses_created, claim: await getClaimDetail(s.ctx.scope.dataId, id, s.ctx.viewer) });
  } catch (err) {
    return spendError(err, "spend.claim.decide");
  }
}
