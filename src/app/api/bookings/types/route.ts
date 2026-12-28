import { NextResponse } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { homeVisitTypeIds } from "@/lib/calendar/booking";
import { schedulingError } from "@/lib/scheduling/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/bookings/types — ids of the booking types that ask the customer for a visit address. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    return NextResponse.json({ home_visit: [...(await homeVisitTypeIds(scope.dataId))] });
  } catch (err) {
    return schedulingError(err, "bookings.types.GET");
  }
}
