import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { parseBody, paramId } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { cancelSeries, listSeriesBookings, rescheduleSeries } from "@/lib/scheduling/series";
import { recordAudit } from "@/lib/audit";
import { Timestamp } from "@/lib/validation/timestamp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/scheduling/series/[id] — all occurrences. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    const bookings = await listSeriesBookings(scope.dataId, await paramId(ctx));
    if (bookings.length === 0) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ bookings });
  } catch (err) {
    return schedulingError(err, "scheduling.series.GET");
  }
}

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("cancel"), from_booking_id: z.string().max(100).nullable().optional(), reason: z.string().trim().max(500).nullable().optional() }).strict(),
  z.object({ action: z.literal("reschedule"), from_booking_id: z.string().min(1).max(100), starts_at: Timestamp, force: z.boolean().optional() }).strict(),
]);

/** POST /api/scheduling/series/[id] — cancel all / this-and-following, or shift this-and-following. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const id = await paramId(ctx);
    if (body.data.action === "cancel") {
      const r = await cancelSeries(scope.dataId, id, { fromBookingId: body.data.from_booking_id, reason: body.data.reason });
      void recordAudit(scope, { action: "booking.series_cancelled", entity: "recurrence", entityId: id, after: { cancelled: r.cancelled.length }, req });
      return NextResponse.json(r);
    }
    const r = await rescheduleSeries(scope.dataId, id, body.data.from_booking_id, body.data.starts_at, { force: body.data.force });
    void recordAudit(scope, { action: "booking.series_rescheduled", entity: "recurrence", entityId: id, after: { moved: r.moved.length, skipped: r.skipped.length }, req });
    return NextResponse.json(r);
  } catch (err) {
    return schedulingError(err, "scheduling.series.POST");
  }
}
