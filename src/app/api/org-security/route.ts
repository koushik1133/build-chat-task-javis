import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { emitEvent } from "@/lib/events/bus";
import { accountErrorResponse, readBody } from "@/lib/security/http";
import { loadOrgPolicy, saveOrgPolicy } from "@/lib/security/session-state";
import { requireStepUp } from "@/lib/security/step-up";
import { AccountError } from "@/lib/security/two-step";
import { graceDaysLeft, validatePolicyChange } from "@/lib/security/two-step-policy";
import { getSessionSecurity } from "@/lib/supabase/server";
import { Timestamp } from "@/lib/validation/timestamp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET — this workspace's two step rule (anyone who can open settings). */
export async function GET() {
  try {
    const scope = await requireScope({ area: "settings" });
    const p = await loadOrgPolicy(scope.dataId);
    return NextResponse.json({ policy: { require_two_step: p.requireTwoStep, grace_until: p.graceUntil ? new Date(p.graceUntil).toISOString() : null, accept_sso: p.acceptSso, grace_days_left: graceDaysLeft(p) }, can_edit: scope.role === "owner" || scope.role === "admin" });
  } catch (err) {
    return accountErrorResponse(err, "org-security.GET");
  }
}

const Body = z.object({ require_two_step: z.boolean(), grace_until: Timestamp.nullable(), accept_sso: z.boolean() }).strict();

/** PUT — change the rule. Owner or admin, with their own two step on and freshly confirmed. */
export async function PUT(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "settings", edit: true });
    if (scope.role !== "owner" && scope.role !== "admin") throw new AccountError("forbidden", 403, "Only an owner or admin can change this.");
    const body = await readBody(req, Body);
    await requireStepUp(scope, "security_policy");
    const me = await getSessionSecurity();
    const next = { requireTwoStep: body.require_two_step, graceUntil: body.grace_until ? new Date(body.grace_until).getTime() : null, acceptSso: body.accept_sso };
    const problem = validatePolicyChange(next, { hasFactor: me?.userId === scope.userId && me.hasFactor });
    if (problem === "enable_yours_first") throw new AccountError(problem, 409, "Turn on two step sign in for your own account first.");
    if (problem === "grace_too_long") throw new AccountError(problem, 400, "The grace date can be at most 90 days away.");
    const before = await loadOrgPolicy(scope.dataId);
    await saveOrgPolicy(scope.dataId, next, scope.userId);
    await recordAudit(scope, { action: "security.policy_changed", entity: "security_policy", entityId: scope.dataId, before: { ...before }, after: { ...next }, req });
    void emitEvent(scope.dataId, { type: "security.policy_changed", entity: "security_policy", entityId: scope.dataId, data: { require_two_step: next.requireTwoStep } });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return accountErrorResponse(err, "org-security.PUT");
  }
}
