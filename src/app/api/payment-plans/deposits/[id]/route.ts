import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { RefundRequestKey } from "@/lib/money/refund-key";
import { refundOnRequestKey } from "@/lib/money/refund-request";
import { applyDepositTo, cancelPendingDeposit, depositLink, forfeitDeposit, getDeposit, listMovements, recordManualDeposit, refundDeposit, resolveStuckRefund } from "@/lib/payment-plans/deposits";
import { PayFlexError, payFlexError } from "@/lib/payment-plans/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const id = await paramId(ctx);
    const deposit = await getDeposit(scope.dataId, id);
    if (!deposit) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ deposit, movements: await listMovements(scope.dataId, id) });
  } catch (err) {
    return payFlexError(err, "payment-plans.deposit.GET");
  }
}

const reason = z.string().trim().min(3).max(300);
const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("refund"), amount_minor: z.number().int().min(1).max(1_000_000_000).optional(), reason, request_key: RefundRequestKey.optional() }).strict(),
  z.object({ action: z.literal("forfeit"), reason }).strict(),
  z.object({ action: z.literal("apply"), invoice_id: z.string().min(1).max(100) }).strict(),
  z.object({ action: z.literal("record"), method: z.enum(["cash", "bank", "manual"]) }).strict(),
  z.object({ action: z.literal("cancel") }).strict(),
  z.object({ action: z.literal("link") }).strict(),
  z.object({ action: z.literal("resolve"), outcome: z.enum(["refunded", "not_refunded"]) }).strict(),
]);

/** POST { action: refund | forfeit | apply | record | cancel | link | resolve } */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, Action);
    if (!body.ok) return body.res;
    if (!(await getDeposit(scope.dataId, id))) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const a = body.data;
    if (a.action === "refund") {
      const { request_key, ...input } = a;
      return await refundOnRequestKey({ dataId: scope.dataId, requestKey: request_key, target: `deposit:${id}`, input, fail: (e) => payFlexError(e, "payment-plans.deposit.POST") }, async (sent) => {
        await refundDeposit(scope.dataId, id, { amountMinor: input.amount_minor, reason: input.reason, actor: scope.userId, onSent: sent });
        await recordAudit(scope, { action: "deposit.refund", entity: "deposit", entityId: id, after: input, req });
        return { status: 200, body: { deposit: await getDeposit(scope.dataId, id) } };
      });
    }
    let url: string | undefined;
    if (a.action === "forfeit") await forfeitDeposit(scope.dataId, id, { reason: a.reason, actor: scope.userId });
    else if (a.action === "apply") await applyDepositTo(scope.dataId, id, a.invoice_id);
    else if (a.action === "record") await recordManualDeposit(scope.dataId, id, a.method, scope.userId);
    else if (a.action === "cancel") {
      if (!(await cancelPendingDeposit(scope.dataId, id))) throw new PayFlexError("not_pending", "Only an unpaid deposit can be cancelled", 409);
    } else if (a.action === "resolve") await resolveStuckRefund(scope.dataId, id, a.outcome, scope.userId);
    else url = (await depositLink(scope.dataId, id)).url;
    await recordAudit(scope, { action: `deposit.${a.action}`, entity: "deposit", entityId: id, after: a, req });
    return NextResponse.json({ deposit: await getDeposit(scope.dataId, id), ...(url ? { url } : {}) });
  } catch (err) {
    return payFlexError(err, "payment-plans.deposit.POST");
  }
}
