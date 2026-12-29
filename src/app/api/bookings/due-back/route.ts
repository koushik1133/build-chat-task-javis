import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { listDueBack, type DueBackVisit } from "@/lib/calendar/due-back";
import { sendDueBack } from "@/lib/calendar/due-back-send";
import { DUE_BACK_SEND_MAX, type DueBackPerson } from "@/lib/calendar/due-back-pure";
import { rebookIntervals } from "@/lib/calendar/booking";
import { parseBody } from "@/lib/money/http";
import { NO_STORE, schedulingError } from "@/lib/scheduling/http";
import { isUuid } from "@/lib/uuid";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const person = ({ slug: _slug, ...p }: DueBackVisit): DueBackPerson => p;

/** GET /api/bookings/due-back — customers who usually would have booked again by now. `enabled` is false until a booking type has a gap set. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "calendar" });
    const [people, gaps] = await Promise.all([listDueBack(scope.dataId), rebookIntervals(scope.dataId)]);
    return NextResponse.json({ enabled: Object.keys(gaps).length > 0, people: people.map(person) }, { headers: NO_STORE });
  } catch (err) {
    return schedulingError(err, "bookings.due-back.GET");
  }
}

const Body = z.object({ booking_ids: z.array(z.string().refine(isUuid, "Not a booking")).min(1).max(DUE_BACK_SEND_MAX) }).strict();

/** POST /api/bookings/due-back — { booking_ids }: email these customers their booking link. Says who was left out and why. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const r = await sendDueBack(scope.dataId, scope.orgSlug, body.data.booking_ids);
    void recordAudit(scope, { action: "booking.due_back_sent", entity: "booking", entityId: body.data.booking_ids[0], after: { sent: r.sent.length, skipped: r.skipped.length }, req });
    return NextResponse.json(r);
  } catch (err) {
    return schedulingError(err, "bookings.due-back.POST");
  }
}
