import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { paramId } from "@/lib/money/http";
import { payFlexError } from "@/lib/payment-plans/errors";
import { textPayLink } from "@/lib/payment-plans/text-pay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/invoices/[id]/text-pay: send the payment link by text message. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const out = await textPayLink(scope.dataId, id);
    await recordAudit(scope, { action: "invoice.text_to_pay", entity: "invoice", entityId: id, after: { outbox_id: out.outbox_id }, req });
    return NextResponse.json({ ok: true, phone: out.phone });
  } catch (err) {
    return payFlexError(err, "invoices.text-pay.POST");
  }
}
