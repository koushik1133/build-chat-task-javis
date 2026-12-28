import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { CHARGE_KINDS, chargeCard, getMethod, removeMethod } from "@/lib/payment-plans/cards";
import { payFlexError } from "@/lib/payment-plans/errors";
import { rateLimitAsync } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const Action = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("charge"),
      kind: z.enum(CHARGE_KINDS),
      amount_minor: z.number().int().min(1).max(1_000_000_000),
      reason: z.string().trim().min(3).max(300),
      booking_id: z.string().min(1).max(100).nullable().optional(),
      request_key: z.string().min(8).max(100).optional(),
      confirm_repeat_of: z.string().min(1).max(100).optional(),
    })
    .strict(),
  z.object({ action: z.literal("remove") }).strict(),
]);

/** POST { action: charge | remove }: charge a saved card with a reason, or take it off file. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, Action);
    if (!body.ok) return body.res;
    const a = body.data;
    if (a.action === "remove") {
      const method = await removeMethod(scope.dataId, id, scope.userId);
      await recordAudit(scope, { action: "card.remove", entity: "saved_payment_method", entityId: id, req });
      return NextResponse.json({ method });
    }
    if (!(await rateLimitAsync(`cardcharge:${scope.dataId}:${scope.userId}`, 20, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const charge = await chargeCard(scope.dataId, { methodId: id, kind: a.kind, amountMinor: a.amount_minor, reason: a.reason, bookingId: a.booking_id ?? null, actor: scope.userId, requestKey: a.request_key ?? null, confirmRepeatOf: a.confirm_repeat_of ?? null });
    await recordAudit(scope, { action: "card.charge", entity: "card_charge", entityId: charge.id, after: { method_id: id, amount_minor: a.amount_minor, kind: a.kind, reason: a.reason, status: charge.status }, req });
    return NextResponse.json({ charge, method: await getMethod(scope.dataId, id) }, { status: charge.status === "failed" ? 402 : 201 });
  } catch (err) {
    return payFlexError(err, "payment-plans.card.POST");
  }
}
