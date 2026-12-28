import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { paymentErrorResponse } from "@/lib/payments/admin";
import { PaymentProviderError } from "@/lib/payments/errors";
import { resolveHold } from "@/lib/payments/holds";
import { readBody } from "@/lib/security/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ action: z.enum(["refund", "credit"]) }).strict();

/** POST { action: refund | credit }: refund the extra, or keep it as a deposit for the customer. Done once. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const { action } = await readBody(req, Body);
    const hold = await resolveHold(scope.dataId, id, action, scope.userId);
    await recordAudit(scope, { action: `payment_hold.${action}`, entity: "payment_hold", entityId: id, after: { amount_minor: hold.amount_minor, currency: hold.currency, invoice_id: hold.invoice_id }, req });
    return NextResponse.json({ hold }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    if (err instanceof PaymentProviderError) return NextResponse.json({ error: "refund_failed", detail: err.message }, { status: 502 });
    return paymentErrorResponse(err, "payments.hold.POST");
  }
}
