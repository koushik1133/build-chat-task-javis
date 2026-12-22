import { type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { RefundBodySchema, refundPayment } from "@/lib/money/credit-notes";
import { errorResponse, paramId, parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { refundOnRequestKey } from "@/lib/money/refund-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/invoices/[id]/refund — { paymentId, amount_minor, credit_note_id?, reason?, request_key? } via the payment's provider. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, RefundBodySchema, 8_000);
    if (!body.ok) return body.res;
    const id = await paramId(ctx);
    const { request_key, ...input } = body.data;
    return await refundOnRequestKey({ dataId: scope.dataId, requestKey: request_key, target: `invoice:${id}`, input, fail: (e) => errorResponse(e, "invoices.id.refund") }, async (sent) => {
      const out = await refundPayment(scope.dataId, id, input, { onSent: sent });
      await recordAudit(scope, { action: "create", entity: "refund", entityId: id, after: { amount_minor: input.amount_minor }, req });
      return { status: 201, body: out };
    });
  } catch (err) {
    return errorResponse(err, "invoices.id.refund");
  }
}
