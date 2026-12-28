import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { createApprovalRule, listApprovalRules } from "@/lib/contracts/approvals";
import { contractErrorResponse } from "@/lib/contracts/http";
import { ApprovalRuleCreateSchema } from "@/lib/contracts/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/contracts/rules — approval rules (readable by anyone with CRM access). */
export async function GET() {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    return NextResponse.json({ rules: await listApprovalRules(scope.dataId) });
  } catch (err) {
    return contractErrorResponse(err, "contracts.rules.GET");
  }
}

/** POST — approval policy is a settings-level change (owners/admins). */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "settings", edit: true });
    const body = await parseBody(req, ApprovalRuleCreateSchema, 16_384);
    if (!body.ok) return body.res;
    return NextResponse.json({ rule: await createApprovalRule(scope.dataId, body.data, scope.userId) }, { status: 201 });
  } catch (err) {
    return contractErrorResponse(err, "contracts.rules.POST");
  }
}
