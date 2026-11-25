import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { StayAction } from "@/lib/property/pure";
import { getStay, listGuests, runStayAction } from "@/lib/property/stays";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** One stay with its guest register. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { id } = await ctx.params;
    const stay = await getStay(scope.dataId, id);
    return stay ? NextResponse.json({ stay, guests: await listGuests(scope.dataId, id) }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return propertyErrorResponse(err, "property.stays.[id].GET");
  }
}

/** Check in, check out, cancel, no-show, send the link again. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, StayAction);
    if (!body.ok) return body.res;
    const stay = await runStayAction(scope.dataId, id, body.data, scope.userId);
    await recordAudit(scope, { action: `stay.${body.data.action}`, entity: "prop_stay", entityId: id, after: { status: stay.status, refund_minor: stay.refund_minor }, req });
    return NextResponse.json({ stay });
  } catch (err) {
    return propertyErrorResponse(err, "property.stays.[id].POST");
  }
}
