import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { joinWaitlist, promoteWaitlist } from "@/lib/scheduling/classes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z
  .object({
    session_id: z.string().max(100).nullable().optional(),
    booking_type_id: z.string().max(100).nullable().optional(),
    window_from: z.string().datetime({ offset: true }).nullable().optional(),
    window_to: z.string().datetime({ offset: true }).nullable().optional(),
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().email().max(320).nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    contact_id: z.string().max(100).nullable().optional(),
  })
  .strict();

/** POST /api/scheduling/waitlist — add someone to a session's (or a type's) waitlist. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const d = body.data;
    const entry = await joinWaitlist(scope.dataId, { sessionId: d.session_id, bookingTypeId: d.booking_type_id, windowFrom: d.window_from, windowTo: d.window_to, name: d.name, email: d.email, phone: d.phone, contactId: d.contact_id });
    return NextResponse.json({ entry }, { status: 201 });
  } catch (err) {
    return schedulingError(err, "scheduling.waitlist.POST");
  }
}

const Promote = z.object({ session_id: z.string().min(1).max(100) }).strict();

/** PATCH /api/scheduling/waitlist — { session_id } re-run promotion now (offers any free seats). */
export async function PATCH(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, Promote);
    if (!body.ok) return body.res;
    return NextResponse.json(await promoteWaitlist(scope.dataId, body.data.session_id));
  } catch (err) {
    return schedulingError(err, "scheduling.waitlist.PATCH");
  }
}
