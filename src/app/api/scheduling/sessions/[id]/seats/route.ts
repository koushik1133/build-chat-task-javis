import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { parseBody, paramId } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { ClassError, bookSeat, joinWaitlist } from "@/lib/scheduling/classes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const Body = z
  .object({
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().email().max(320).nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    contact_id: z.string().max(100).nullable().optional(),
    waive_payment: z.boolean().optional(),
    /** When full, add to the waitlist instead of failing. */
    waitlist_if_full: z.boolean().optional(),
  })
  .strict();

/** POST /api/scheduling/sessions/[id]/seats — staff books a seat (201) or waitlists when full (202). */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const sessionId = await paramId(ctx);
    const input = { name: body.data.name, email: body.data.email ?? null, phone: body.data.phone ?? null, contactId: body.data.contact_id ?? null };
    try {
      const booked = await bookSeat(scope.dataId, sessionId, { ...input, source: "manual", waivePayment: body.data.waive_payment });
      return NextResponse.json({ seat: booked.seat, pack_id: booked.packId }, { status: 201 });
    } catch (err) {
      if (err instanceof ClassError && err.code === "full" && body.data.waitlist_if_full) {
        const entry = await joinWaitlist(scope.dataId, { sessionId, ...input });
        return NextResponse.json({ waitlist: entry }, { status: 202 });
      }
      throw err;
    }
  } catch (err) {
    return schedulingError(err, "scheduling.seats.POST");
  }
}
