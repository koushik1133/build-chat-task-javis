import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { createHireBooking, listHireBookings } from "@/lib/property/hire";
import { HireBookingInput } from "@/lib/property/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/property/hire/bookings?status=open */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const sp = req.nextUrl.searchParams;
    return NextResponse.json({ bookings: await listHireBookings(scope.dataId, { status: sp.get("status"), itemId: sp.get("item_id") }) });
  } catch (err) {
    return propertyErrorResponse(err, "property.hire.bookings.GET");
  }
}

/** Reserve, bill the hire and ask for the deposit. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, HireBookingInput);
    if (!body.ok) return body.res;
    const booking = await createHireBooking(scope.dataId, body.data, scope.userId);
    await recordAudit(scope, { action: "hire.create", entity: "hire_booking", entityId: booking.id, after: { number: booking.number }, req });
    return NextResponse.json({ booking }, { status: 201 });
  } catch (err) {
    return propertyErrorResponse(err, "property.hire.bookings.POST");
  }
}
