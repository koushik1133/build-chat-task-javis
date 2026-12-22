import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { getBookingBilling, invoiceBooking } from "@/lib/calendar/booking-invoice";
import { schedulingError } from "@/lib/scheduling/http";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/bookings/[id]/invoice — what would be invoiced (service, price, customer, deposit) and the invoice if one exists. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing" });
    // Appointments are the calendar's: the person also needs to see them.
    if (!scope.can("calendar")) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    const { id } = await ctx.params;
    return NextResponse.json({ billing: await getBookingBilling(scope.dataId, id) });
  } catch (err) {
    return schedulingError(err, "bookings.invoice.GET");
  }
}

/**
 * POST /api/bookings/[id]/invoice — staff choose to invoice the appointment. Prefilled with the customer, service, price and
 * tax; returns the existing invoice instead of a second one (also when its deposit already drafted it).
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    // Appointments are the calendar's: the person also needs to see them.
    if (!scope.can("calendar")) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    const r = await invoiceBooking(scope.dataId, id);
    if (r.created) void recordAudit(scope, { action: "booking.invoiced", entity: "booking", entityId: id, after: { invoice_id: r.invoice.id }, req });
    return NextResponse.json({ invoice: r.invoice, created: r.created, note: r.note, billing: await getBookingBilling(scope.dataId, id) }, { status: r.created ? 201 : 200 });
  } catch (err) {
    return schedulingError(err, "bookings.invoice.POST");
  }
}
