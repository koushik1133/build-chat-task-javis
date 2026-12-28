import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { payFlexError } from "@/lib/payment-plans/errors";
import { cancelPlan, getPlan, nextPayUrl, payOffPlan, planLink, retryPlan } from "@/lib/payment-plans/plans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const plan = await getPlan(scope.dataId, await paramId(ctx));
    return plan ? NextResponse.json({ plan }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return payFlexError(err, "payment-plans.item.GET");
  }
}

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("cancel"), reason: z.string().trim().max(300).nullable().optional() }).strict(),
  z.object({ action: z.literal("pay_off") }).strict(),
  z.object({ action: z.literal("retry") }).strict(),
  z.object({ action: z.literal("link") }).strict(),
  z.object({ action: z.literal("pay_link") }).strict(),
]);

/** POST { action: cancel | pay_off | retry | link | pay_link } */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, Action);
    if (!body.ok) return body.res;
    const before = await getPlan(scope.dataId, id);
    if (!before) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const a = body.data;
    let extra: Record<string, unknown> = {};
    if (a.action === "cancel") await cancelPlan(scope.dataId, id, a.reason ?? null);
    else if (a.action === "pay_off") await payOffPlan(scope.dataId, id);
    else if (a.action === "retry") extra = { outcome: (await retryPlan(scope.dataId, id)).outcome };
    else if (a.action === "link") extra = { url: (await planLink(scope.dataId, before)).url };
    else extra = { url: await nextPayUrl(scope.dataId, id) };
    await recordAudit(scope, { action: `payment_plan.${a.action}`, entity: "payment_plan", entityId: id, req });
    return NextResponse.json({ plan: await getPlan(scope.dataId, id), ...extra });
  } catch (err) {
    return payFlexError(err, "payment-plans.item.POST");
  }
}
