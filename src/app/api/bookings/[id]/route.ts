import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { BookingConflictError, BookingMoveWarning, BookingValidationError, cancelBooking, getBooking, getBookingExtras, getBookingType, orgTimezone, rescheduleBooking, setBookingStatus } from "@/lib/calendar/booking";
import { getBookingBilling } from "@/lib/calendar/booking-invoice";
import { query, queryOne } from "@/lib/dsql";
import { formatAddress } from "@/lib/scheduling/pure";
import { getBookingSeries } from "@/lib/scheduling/series";
import { recordAudit } from "@/lib/audit";
import { Timestamp } from "@/lib/validation/timestamp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/bookings/[id] — the booking plus what staff need on the detail panel: the customer's contact record, where
 * the visit is, the job made from it, and (with billing access) what can be invoiced.
 */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar" });
    const { id } = await ctx.params;
    const booking = await getBooking(scope.dataId, id);
    if (!booking) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const [type, extras, contact, job, timezone, series] = await Promise.all([
      booking.booking_type_id ? getBookingType(scope.dataId, booking.booking_type_id) : Promise.resolve(null),
      getBookingExtras(scope.dataId, [booking.id]),
      booking.contact_id ? queryOne<{ id: string; full_name: string; email: string | null; phone: string | null }>(`SELECT id, full_name, email, phone FROM crm_contacts WHERE user_id = $1 AND id = $2`, [scope.dataId, booking.contact_id]) : Promise.resolve(null),
      query<{ id: string; number: string; status: string }>(`SELECT id, number, status FROM service_jobs WHERE user_id = $1 AND booking_id = $2 AND status <> 'cancelled' ORDER BY created_at DESC LIMIT 1`, [scope.dataId, booking.id]).then((r) => r[0] ?? null).catch(() => null),
      orgTimezone(scope.dataId),
      // Newer columns: a database without them still shows the booking, just without the repeat actions.
      getBookingSeries(scope.dataId, booking.id).catch(() => null),
    ]);
    const site = extras.get(booking.id)?.site_address ?? null;
    const billing = scope.can("billing") ? await getBookingBilling(scope.dataId, booking.id).catch(() => null) : null;
    return NextResponse.json({
      booking,
      detail: {
        service: type?.name ?? "Appointment",
        price_minor: type?.price_minor == null ? null : Number(type.price_minor),
        currency: type?.currency ?? null,
        timezone,
        contact,
        site_address: site,
        address_text: formatAddress(site),
        job,
        series,
        billing,
        can_invoice: scope.can("billing", true),
      },
    });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

const RescheduleBody = z.object({ startsAt: Timestamp, force: z.boolean().optional(), moveJob: z.boolean().optional() });

/**
 * PATCH /api/bookings/[id] — { action: "cancel" | "complete" | "no_show", reason? } or
 * { action: "reschedule", startsAt, moveJob?, force? } (staff move: clash checks, customer notified by email).
 * Blocked time, leave or off hours answer 409 "confirm_move" with `warnings`; send `force: true` to move anyway.
 * `moveJob` moves the scheduled field job made from the booking; `job` in the reply says whether it moved.
 */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const { id } = await ctx.params;
    const body = (await req.json().catch(() => ({}))) as { action?: string; status?: string; reason?: string; startsAt?: unknown };
    const action = body.action ?? body.status;
    let booking = null;
    let job = null;
    if (action === "cancel" || action === "cancelled") booking = await cancelBooking(scope.dataId, id, typeof body.reason === "string" ? body.reason.slice(0, 500) : undefined);
    else if (action === "complete" || action === "completed") booking = await setBookingStatus(scope.dataId, id, "completed");
    else if (action === "no_show") booking = await setBookingStatus(scope.dataId, id, "no_show");
    else if (action === "reschedule") {
      const parsed = RescheduleBody.safeParse(body);
      if (!parsed.success) return NextResponse.json({ error: "startsAt must be a date and time" }, { status: 400 });
      const { job_move, ...moved } = await rescheduleBooking(scope.dataId, id, parsed.data.startsAt, "staff", { force: parsed.data.force, moveJob: parsed.data.moveJob, actor: scope.userId });
      booking = moved;
      job = job_move ?? null;
    } else return NextResponse.json({ error: "action must be cancel, complete, no_show or reschedule" }, { status: 400 });
    if (!booking) return NextResponse.json({ error: "not_found" }, { status: 404 });
    void recordAudit(scope, { action: `booking.${action === "reschedule" ? "rescheduled" : String(action)}`, entity: "booking", entityId: id, req });
    return NextResponse.json(action === "reschedule" ? { booking, job } : { booking });
  } catch (err) {
    if (err instanceof BookingMoveWarning) return NextResponse.json({ error: "confirm_move", detail: err.message, warnings: err.warnings }, { status: 409 });
    if (err instanceof BookingConflictError) return NextResponse.json({ error: "conflict", detail: "That time is already taken by another booking, a blocked time or the team member's work." }, { status: 409 });
    if (err instanceof BookingValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
