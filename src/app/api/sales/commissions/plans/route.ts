import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { createPlan, listPlans } from "@/lib/sales/commissions";
import { salesError, salesScope } from "@/lib/sales/http";
import { CommissionPlanSchema } from "@/lib/sales/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const s = await salesScope(true, "billing");
  if (!s.ok) return s.res;
  try {
    return NextResponse.json({ plans: await listPlans(s.scope.dataId) });
  } catch (err) {
    return salesError(err, "sales.plans.GET");
  }
}

export async function POST(req: NextRequest) {
  const s = await salesScope(true, "billing");
  if (!s.ok) return s.res;
  const body = await parseBody(req, CommissionPlanSchema);
  if (!body.ok) return body.res;
  try {
    const plan = await createPlan(s.scope.dataId, body.data);
    void recordAudit(s.scope, { action: "commission_plan.create", entity: "commission_plan", entityId: plan.id, after: { name: plan.name, kind: plan.kind, rate_bp: plan.rate_bp }, req });
    return NextResponse.json({ plan }, { status: 201 });
  } catch (err) {
    return salesError(err, "sales.plans.POST");
  }
}
