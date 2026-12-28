import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { memberErrorResponse } from "@/lib/memberships/http";
import { AccessRuleInput, saveAccessRule } from "@/lib/memberships/class-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PUT /api/memberships/class-access/[typeId] { mode, plan_ids, discount_percent? } */
export async function PUT(req: NextRequest, ctx: { params: Promise<{ typeId: string }> }) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const { typeId } = await ctx.params;
    if (!typeId || typeId.length > 100) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const body = await parseBody(req, AccessRuleInput);
    if (!body.ok) return body.res;
    const rule = await saveAccessRule(scope.dataId, typeId, body.data, scope.userId);
    void recordAudit(scope, { action: "class.access_changed", entity: "booking_type", entityId: typeId, after: { mode: rule.mode, plans: rule.planIds.length, discount_bp: rule.discountBp }, req });
    return NextResponse.json({ rule });
  } catch (err) {
    return memberErrorResponse(err, "memberships.class-access.PUT");
  }
}
