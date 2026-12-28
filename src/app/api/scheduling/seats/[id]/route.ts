import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { parseBody, paramId } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { cancelSeat, checkInSeat } from "@/lib/scheduling/classes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const Patch = z
  .object({
    action: z.enum(["attended", "no_show", "booked", "cancel"]),
    /** No-show: raise the booking type's no-show fee (default true when one is configured). */
    charge_fee: z.boolean().optional(),
    reason: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

/** PATCH /api/scheduling/seats/[id] — check-in (attended / no_show / undo) or cancel. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, Patch);
    if (!body.ok) return body.res;
    const id = await paramId(ctx);
    if (body.data.action === "cancel") {
      const seat = await cancelSeat(scope.dataId, id, body.data.reason);
      if (!seat) return NextResponse.json({ error: "not_found" }, { status: 404 });
      return NextResponse.json({ seat });
    }
    const seat = await checkInSeat(scope.dataId, id, body.data.action, { chargeFee: body.data.charge_fee });
    return NextResponse.json({ seat });
  } catch (err) {
    return schedulingError(err, "scheduling.seat.PATCH");
  }
}
