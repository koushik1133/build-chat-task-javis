import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { decideApplication, getApplication } from "@/lib/property/leasing";
import { ApplicationDecision } from "@/lib/property/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** One application. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { id } = await ctx.params;
    const application = await getApplication(scope.dataId, id);
    const seen = application && !scope.can("billing", true) ? { ...application, income_minor: null, employment: null } : application;
    return seen ? NextResponse.json({ application: seen }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return propertyErrorResponse(err, "property.applications.[id].GET");
  }
}

/** A person decides. There is no automatic scoring or rejection. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, ApplicationDecision);
    if (!body.ok) return body.res;
    const application = await decideApplication(scope.dataId, id, body.data, scope.userId);
    await recordAudit(scope, { action: "property_application.decide", entity: "prop_application", entityId: id, after: { status: body.data.status, reason: body.data.reason ?? null }, req });
    return NextResponse.json({ application });
  } catch (err) {
    return propertyErrorResponse(err, "property.applications.[id].PATCH");
  }
}
