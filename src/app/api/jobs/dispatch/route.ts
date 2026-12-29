import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { NO_STORE, schedulingError } from "@/lib/scheduling/http";
import { dispatchDay, orderRoute } from "@/lib/scheduling/jobs";
import { isValidYmd } from "@/lib/workforce/pure";
import { CalendarDate } from "@/lib/validation/calendar-date";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/jobs/dispatch?date=YYYY-MM-DD — staff lanes, the day's jobs + bookings, unscheduled tray. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    const date = req.nextUrl.searchParams.get("date") ?? new Date().toISOString().slice(0, 10);
    if (!isValidYmd(date)) return NextResponse.json({ error: "invalid_date" }, { status: 400 });
    return NextResponse.json(await dispatchDay(scope.dataId, date), { headers: NO_STORE });
  } catch (err) {
    return schedulingError(err, "jobs.dispatch.GET");
  }
}

const Body = z
  .object({
    date: CalendarDate,
    staff_id: z.string().max(100).nullable().optional(),
    /** Manual order (job ids). Omit to order by nearest neighbour over coordinates. */
    order: z.array(z.string().min(1).max(100)).max(500).nullable().optional(),
  })
  .strict();

/** POST /api/jobs/dispatch — set the route order for a day (nearest neighbour or manual). */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    if (!isValidYmd(body.data.date)) return NextResponse.json({ error: "invalid_date" }, { status: 400 });
    const order = await orderRoute(scope.dataId, body.data.date, { staffId: body.data.staff_id, manual: body.data.order });
    return NextResponse.json({ order });
  } catch (err) {
    return schedulingError(err, "jobs.dispatch.POST");
  }
}
