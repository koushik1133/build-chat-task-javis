import { NextResponse, type NextRequest } from "next/server";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";
import { applyPlan, PlannerApplySchema } from "@/lib/manufacturing/planner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/manufacturing/planner/apply — create the accepted suggestions as draft production + purchase orders. */
export async function POST(req: NextRequest) {
  const g = await mfgGuard(req, { edit: true, bucket: "planner.apply", limit: 20 });
  if (!g.ok) return g.res;
  try {
    const body = await parseBody(req, PlannerApplySchema, 128_000);
    if (!body.ok) return body.res;
    const out = await applyPlan(g.scope.dataId, body.data, g.scope.userId);
    void recordAudit({ dataId: g.scope.dataId, userId: g.scope.userId }, { action: "planner.applied", entity: "production_plan", after: { production_orders: out.production_orders.map((o) => o.number), purchase_orders: out.purchase_orders.map((p) => p.number) }, req });
    return NextResponse.json(out, { status: 201 });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.planner.apply.POST");
  }
}
