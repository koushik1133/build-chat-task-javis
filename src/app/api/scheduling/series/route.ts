import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { SeriesInputSchema, createAppointmentSeries } from "@/lib/scheduling/series";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/scheduling/series — recurring appointments for one customer; clashing dates are skipped and reported. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, SeriesInputSchema);
    if (!body.ok) return body.res;
    const r = await createAppointmentSeries(scope.dataId, body.data);
    void recordAudit(scope, { action: "booking.series_created", entity: "recurrence", entityId: r.seriesId, after: { created: r.created.length, skipped: r.skipped.length }, req });
    return NextResponse.json({ series_id: r.seriesId, bookings: r.created, skipped: r.skipped }, { status: 201 });
  } catch (err) {
    return schedulingError(err, "scheduling.series.POST");
  }
}
