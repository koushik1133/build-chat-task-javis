import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { deleteApprovalRule, updateApprovalRule } from "@/lib/contracts/approvals";
import { contractErrorResponse } from "@/lib/contracts/http";
import { ApprovalRulePatchSchema } from "@/lib/contracts/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "settings", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, ApprovalRulePatchSchema, 16_384);
    if (!body.ok) return body.res;
    return NextResponse.json({ rule: await updateApprovalRule(scope.dataId, id, body.data, scope.userId) });
  } catch (err) {
    return contractErrorResponse(err, "contracts.rule.PATCH");
  }
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "settings", edit: true });
    const { id } = await ctx.params;
    if (!(await deleteApprovalRule(scope.dataId, id, scope.userId))) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return contractErrorResponse(err, "contracts.rule.DELETE");
  }
}
