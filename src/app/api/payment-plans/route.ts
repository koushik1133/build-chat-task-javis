import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { payFlexError } from "@/lib/payment-plans/errors";
import { PlanInputSchema, createPlan, listPlans } from "@/lib/payment-plans/plans";
import { PLAN_STATUSES } from "@/lib/payment-plans/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/payment-plans?status=&invoice_id=&contact_id= */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const sp = req.nextUrl.searchParams;
    const status = sp.get("status");
    const plans = await listPlans(scope.dataId, { status: status && (PLAN_STATUSES as readonly string[]).includes(status) ? status : null, invoiceId: sp.get("invoice_id"), contactId: sp.get("contact_id"), limit: 100 });
    return NextResponse.json({ plans });
  } catch (err) {
    return payFlexError(err, "payment-plans.GET");
  }
}

/** POST /api/payment-plans: split an invoice into instalments. The customer agrees before anything is charged. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, PlanInputSchema);
    if (!body.ok) return body.res;
    const out = await createPlan(scope.dataId, body.data, scope.userId);
    await recordAudit(scope, { action: "payment_plan.create", entity: "payment_plan", entityId: out.plan.id, after: { invoice_id: out.plan.invoice_id, total_minor: out.plan.total_minor, count: out.plan.instalment_count }, req });
    return NextResponse.json(out, { status: 201 });
  } catch (err) {
    return payFlexError(err, "payment-plans.POST");
  }
}
