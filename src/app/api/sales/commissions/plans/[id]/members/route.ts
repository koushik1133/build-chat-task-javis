import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { assignPlan, unassignPlan } from "@/lib/sales/commissions";
import { idParam, salesError, salesScope } from "@/lib/sales/http";
import { AssignmentSchema } from "@/lib/sales/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, ctx: Ctx) {
  const s = await salesScope(true, "billing");
  if (!s.ok) return s.res;
  const body = await parseBody(req, AssignmentSchema);
  if (!body.ok) return body.res;
  try {
    const plan = await assignPlan(s.scope.dataId, await idParam(ctx), body.data);
    void recordAudit(s.scope, { action: "commission_plan.assign", entity: "commission_plan", entityId: plan.id, after: body.data, req });
    return NextResponse.json({ plan }, { status: 201 });
  } catch (err) {
    return salesError(err, "sales.plan.members.POST");
  }
}

const Remove = z.object({ assignment_id: z.string().min(1).max(100) }).strict();

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const s = await salesScope(true, "billing");
  if (!s.ok) return s.res;
  const body = await parseBody(req, Remove);
  if (!body.ok) return body.res;
  try {
    const plan = await unassignPlan(s.scope.dataId, await idParam(ctx), body.data.assignment_id);
    void recordAudit(s.scope, { action: "commission_plan.unassign", entity: "commission_plan", entityId: plan.id, after: body.data, req });
    return NextResponse.json({ plan });
  } catch (err) {
    return salesError(err, "sales.plan.members.DELETE");
  }
}
