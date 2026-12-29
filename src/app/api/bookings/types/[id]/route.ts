import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { setTypeHomeVisit, setTypeRebookAfter } from "@/lib/calendar/booking";
import { parseBody } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const Body = z
  .object({ home_visit: z.boolean().optional(), rebook_after_days: z.number().int().min(1).max(730).nullable().optional() })
  .strict()
  .refine((b) => b.home_visit !== undefined || b.rebook_after_days !== undefined, "Nothing to change");

/**
 * PATCH /api/bookings/types/[id] — { home_visit }: the public booking page asks for the address where the visit happens.
 * { rebook_after_days }: how long after a visit customers usually come back (1-730 days; null turns "Due back" off).
 */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const { id } = await ctx.params;
    const { home_visit, rebook_after_days } = body.data;
    if (home_visit !== undefined && !(await setTypeHomeVisit(scope.dataId, id, home_visit))) return NextResponse.json({ error: "not_found" }, { status: 404 });
    if (rebook_after_days !== undefined && !(await setTypeRebookAfter(scope.dataId, id, rebook_after_days))) return NextResponse.json({ error: "not_found" }, { status: 404 });
    void recordAudit(scope, { action: "booking_type.updated", entity: "booking_type", entityId: id, after: body.data, req });
    return NextResponse.json({ ok: true, ...body.data });
  } catch (err) {
    return schedulingError(err, "bookings.types.PATCH");
  }
}
