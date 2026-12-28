import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { updatePlan } from "@/lib/sales/commissions";
import { idParam, salesError, salesScope } from "@/lib/sales/http";
import { CommissionPlanSchema } from "@/lib/sales/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Patch = z.object({ terms: CommissionPlanSchema.optional(), name: z.string().trim().min(1).max(120).optional(), active: z.boolean().optional() }).strict();

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await salesScope(true, "billing");
  if (!s.ok) return s.res;
  const body = await parseBody(req, Patch);
  if (!body.ok) return body.res;
  try {
    const plan = await updatePlan(s.scope.dataId, await idParam(ctx), body.data);
    void recordAudit(s.scope, { action: "commission_plan.update", entity: "commission_plan", entityId: plan.id, after: body.data as Record<string, unknown>, req });
    return NextResponse.json({ plan });
  } catch (err) {
    return salesError(err, "sales.plan.PATCH");
  }
}
