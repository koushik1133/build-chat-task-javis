import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { PAYMENT_METHODS, getBookingBilling, recordBookingPayment } from "@/lib/calendar/booking-invoice";
import { parseBody } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const Body = z.object({ method: z.enum(PAYMENT_METHODS), amount_minor: z.number().int().min(1).max(1_000_000_000_000).nullable().optional() }).strict();

/**
 * POST /api/bookings/[id]/invoice/payment — { method, amount_minor? } payment taken at the appointment (cash, card machine,
 * bank transfer) against this appointment's own invoice. Any held deposit is credited first; no amount = all that is still owed.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    if (!scope.can("calendar")) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const { id } = await ctx.params;
    const r = await recordBookingPayment(scope.dataId, id, { method: body.data.method, amount_minor: body.data.amount_minor ?? null });
    if (r.paid_minor > 0) void recordAudit(scope, { action: "booking.payment_recorded", entity: "booking", entityId: id, after: { invoice_id: r.invoice.id, amount_minor: r.paid_minor, method: body.data.method }, req });
    return NextResponse.json({ invoice: r.invoice, paid_minor: r.paid_minor, deposit_credited_minor: r.deposit_credited_minor, billing: await getBookingBilling(scope.dataId, id) });
  } catch (err) {
    return schedulingError(err, "bookings.invoice.payment.POST");
  }
}
