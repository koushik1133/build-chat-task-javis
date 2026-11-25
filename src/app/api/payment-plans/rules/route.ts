import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { payFlexError } from "@/lib/payment-plans/errors";
import { RULE_TARGETS, type RuleTarget } from "@/lib/payment-plans/pure";
import { PaymentRuleSchema, deleteRule, listRules, saveRule } from "@/lib/payment-plans/rules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const areaFor = (kind: RuleTarget | null) => (kind === "booking_type" ? ("calendar" as const) : ("billing" as const));

/** GET /api/payment-plans/rules?kind=booking_type|quote|service */
export async function GET(req: NextRequest) {
  try {
    const kind = z.enum(RULE_TARGETS).safeParse(req.nextUrl.searchParams.get("kind"));
    const scope = await requireScope({ area: areaFor(kind.success ? kind.data : null), edit: false });
    return NextResponse.json({ rules: await listRules(scope.dataId, kind.success ? kind.data : undefined) });
  } catch (err) {
    return payFlexError(err, "payment-plans.rules.GET");
  }
}

/** PUT: create or replace the rule of one booking type, quote or service. */
export async function PUT(req: NextRequest) {
  try {
    // Signed in before the body is read; the target decides which permission is needed.
    await requireScope();
    const body = await parseBody(req, PaymentRuleSchema);
    if (!body.ok) return body.res;
    const scope = await requireScope({ area: areaFor(body.data.target_kind), edit: true });
    const rule = await saveRule(scope.dataId, body.data);
    await recordAudit(scope, { action: "payment_rule.save", entity: "payment_rule", entityId: rule.id, after: body.data, req });
    return NextResponse.json({ rule });
  } catch (err) {
    return payFlexError(err, "payment-plans.rules.PUT");
  }
}

const Del = z.object({ target_kind: z.enum(RULE_TARGETS), target_id: z.string().min(1).max(100) }).strict();

export async function DELETE(req: NextRequest) {
  try {
    await requireScope();
    const body = await parseBody(req, Del);
    if (!body.ok) return body.res;
    const scope = await requireScope({ area: areaFor(body.data.target_kind), edit: true });
    const ok = await deleteRule(scope.dataId, body.data.target_kind, body.data.target_id);
    if (!ok) return NextResponse.json({ error: "not_found" }, { status: 404 });
    await recordAudit(scope, { action: "payment_rule.delete", entity: "payment_rule", entityId: `${body.data.target_kind}:${body.data.target_id}`, req });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return payFlexError(err, "payment-plans.rules.DELETE");
  }
}
