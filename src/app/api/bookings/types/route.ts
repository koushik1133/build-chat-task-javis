import { NextResponse } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { homeVisitTypeIds, rebookIntervals } from "@/lib/calendar/booking";
import { schedulingError } from "@/lib/scheduling/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/bookings/types — the booking types that ask for a visit address, and after how many days customers of each usually come back. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    const [homeVisit, rebookAfter] = await Promise.all([homeVisitTypeIds(scope.dataId), rebookIntervals(scope.dataId)]);
    return NextResponse.json({ home_visit: [...homeVisit], rebook_after: rebookAfter });
  } catch (err) {
    return schedulingError(err, "bookings.types.GET");
  }
}
