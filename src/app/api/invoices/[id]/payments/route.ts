import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { getInvoice, listPayments, PaymentTooLargeError } from "@/lib/money/invoices";
import { ManualPaymentSchema, recordManualPayment } from "@/lib/money/manual-payments";
import { errorResponse, paramId, parseBody } from "@/lib/money/http";
import { rateLimitAsync } from "@/lib/request-limits";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/invoices/[id]/payments — payment rows incl. refund columns (for the refund dialog and the payment list). */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing" });
    const id = await paramId(ctx);
    const invoice = await getInvoice(scope.dataId, id);
    if (!invoice) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const payments = (await listPayments(id)).map((p) => ({
      id: p.id,
      provider: p.provider,
      provider_ref: p.provider_ref,
      method: p.method ?? null,
      reference: p.reference ?? null,
      amount_minor: Number(p.amount_minor),
      currency: p.currency,
      status: p.status,
      created_at: p.created_at,
      refunded_minor: Number(p.refunded_minor ?? 0),
      refunded_at: p.refunded_at ?? null,
      refund_ref: p.refund_ref ?? null,
      receipt_sent_at: p.receipt_sent_at ?? null,
    }));
    return NextResponse.json({ payments });
  } catch (err) {
    return errorResponse(err, "invoices.id.payments.GET");
  }
}

/**
 * POST /api/invoices/[id]/payments — record a payment taken outside the payment provider (cash, bank transfer, cheque,
 * card machine, UPI, other): { amount_minor, method, paid_on?, reference?, idempotency_key?, send_receipt? }.
 * More than the balance is refused; sending the same idempotency_key again answers 200 and records nothing more.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const rl = await rateLimitAsync(`invoice-payment:${scope.dataId}`, 120, 60_000);
    if (!rl.allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const body = await parseBody(req, ManualPaymentSchema, 8_000);
    if (!body.ok) return body.res;
    const id = await paramId(ctx);
    let out;
    try {
      out = await recordManualPayment(scope.dataId, id, body.data);
    } catch (err) {
      if (err instanceof PaymentTooLargeError) return NextResponse.json({ error: "payment_too_large", detail: err.message, outstanding_minor: err.outstanding_minor }, { status: 409 });
      throw err;
    }
    if (!out.duplicate) {
      await recordAudit(scope, { action: "create", entity: "payment", entityId: out.payment_id ?? id, after: { invoice_id: id, amount_minor: body.data.amount_minor, method: body.data.method }, req });
    }
    return NextResponse.json({ invoice: out.invoice, payment_id: out.payment_id, duplicate: out.duplicate }, { status: out.duplicate ? 200 : 201 });
  } catch (err) {
    return errorResponse(err, "invoices.id.payments.POST");
  }
}
