import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { depositFor } from "@/lib/property/deposits";
import { getHireBooking, runHireAction } from "@/lib/property/hire";
import { HireAction } from "@/lib/property/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** One booking with its deposit. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { id } = await ctx.params;
    const booking = await getHireBooking(scope.dataId, id);
    return booking ? NextResponse.json({ booking, deposit: await depositFor(scope.dataId, "hire", id) }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return propertyErrorResponse(err, "property.hire.bookings.[id].GET");
  }
}

/** Check out, check in, cancel. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, HireAction);
    if (!body.ok) return body.res;
    const out = await runHireAction(scope.dataId, id, body.data, scope.userId);
    await recordAudit(scope, { action: `hire.${body.data.action}`, entity: "hire_booking", entityId: id, after: { status: out.booking.status, damage_minor: out.booking.damage_minor }, req });
    return NextResponse.json(out);
  } catch (err) {
    return propertyErrorResponse(err, "property.hire.bookings.[id].POST");
  }
}
