import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { spendContext, spendError } from "@/lib/spend/http";
import { getPolicy, listStaffManagers, orgApproverOptions, savePolicy } from "@/lib/spend/people";
import { PolicyConfigSchema } from "@/lib/spend/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/spend/policy — everyone filing claims can read the policy; finance also gets approver options + staff/manager list. */
export async function GET(req: NextRequest) {
  const s = await spendContext(req);
  if (!s.ok) return s.res;
  try {
    const { scope, viewer } = s.ctx;
    const policy = await getPolicy(scope.dataId);
    if (!viewer.canEditBilling) return NextResponse.json({ policy, can_edit: false });
    const [approvers, staff] = await Promise.all([orgApproverOptions(scope.orgId), listStaffManagers(scope.dataId)]);
    return NextResponse.json({ policy, can_edit: true, approvers, staff: staff.map((st) => ({ id: st.id, display_name: st.display_name, manager_id: st.manager_id, has_login: Boolean(st.membership_id) })) });
  } catch (err) {
    return spendError(err, "spend.policy.GET");
  }
}

const PutBody = z.object({ name: z.string().trim().min(1).max(120).optional(), config: PolicyConfigSchema }).strict();

/** PUT /api/spend/policy — replace the policy (billing edit). */
export async function PUT(req: NextRequest) {
  const s = await spendContext(req, { finance: true, write: true });
  if (!s.ok) return s.res;
  const body = await parseBody(req, PutBody, 64_000);
  if (!body.ok) return body.res;
  try {
    const keys = body.data.config.categories.map((c) => c.key);
    if (new Set(keys).size !== keys.length) return NextResponse.json({ error: "bad_request", detail: "Category keys must be unique." }, { status: 400 });
    const before = await getPolicy(s.ctx.scope.dataId);
    const policy = await savePolicy(s.ctx.scope.dataId, body.data.config, s.ctx.scope.userId, body.data.name);
    void recordAudit(s.ctx.scope, { action: "expense_policy.update", entity: "expense_policy", entityId: policy.id ?? "default", before: { config: before.config }, after: { config: policy.config }, req }).catch(() => undefined);
    return NextResponse.json({ policy });
  } catch (err) {
    return spendError(err, "spend.policy.PUT");
  }
}
