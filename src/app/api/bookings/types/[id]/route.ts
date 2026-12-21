import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { setTypeHomeVisit } from "@/lib/calendar/booking";
import { parseBody } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const Body = z.object({ home_visit: z.boolean() }).strict();

/** PATCH /api/bookings/types/[id] — { home_visit }: the public booking page asks for the address where the visit happens. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const { id } = await ctx.params;
    if (!(await setTypeHomeVisit(scope.dataId, id, body.data.home_visit))) return NextResponse.json({ error: "not_found" }, { status: 404 });
    void recordAudit(scope, { action: "booking_type.updated", entity: "booking_type", entityId: id, after: { home_visit: body.data.home_visit }, req });
    return NextResponse.json({ ok: true, home_visit: body.data.home_visit });
  } catch (err) {
    return schedulingError(err, "bookings.types.PATCH");
  }
}
