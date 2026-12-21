import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { getInvoice, listPayments } from "@/lib/money/invoices";
import { sendPaymentReceipt } from "@/lib/money/receipts";
import { errorResponse, parseBody } from "@/lib/money/http";
import { rateLimitAsync } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ to: z.string().trim().email().max(200).optional() }).strict();

const WHY: Record<string, string> = {
  opted_out: "This customer asked not to get receipt emails.",
  erased: "This person asked to be erased and cannot be emailed.",
  no_contact: "Add a customer with an email address to this invoice first, or type an address to send it to.",
  no_email: "This customer has no email address. Add one, or type an address to send it to.",
  not_succeeded: "Only a payment that went through has a receipt.",
  internal: "This was settled from a gift card or a held deposit, so there is no receipt to send.",
};

/** POST /api/invoices/[id]/payments/[paymentId]/receipt — email the receipt for one payment again ({ to? }). */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string; paymentId: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const rl = await rateLimitAsync(`receipt-resend:${scope.dataId}`, 30, 60_000);
    if (!rl.allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const body = await parseBody(req, Body, 2_000);
    if (!body.ok) return body.res;
    const { id, paymentId } = await ctx.params;
    // The payment has to be on an invoice of this workspace: an id from somewhere else finds nothing.
    const invoice = await getInvoice(scope.dataId, id);
    if (!invoice) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const payment = (await listPayments(invoice.id)).find((p) => p.id === paymentId);
    if (!payment) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const res = await sendPaymentReceipt(payment.id, { force: true, to: body.data.to ?? null });
    if (!res.sent) return NextResponse.json({ error: res.reason ?? "not_sent", detail: WHY[res.reason ?? ""] ?? "The receipt was not sent." }, { status: 409 });
    return NextResponse.json({ sent: true, to: res.to, number: res.number });
  } catch (err) {
    return errorResponse(err, "invoices.id.payments.receipt.POST");
  }
}
