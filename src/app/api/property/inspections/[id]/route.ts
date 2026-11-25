import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { getInspection, updateInspection } from "@/lib/property/inspections";
import { InspectionPatch } from "@/lib/property/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** One inspection. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { id } = await ctx.params;
    const inspection = await getInspection(scope.dataId, id);
    return inspection ? NextResponse.json({ inspection }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return propertyErrorResponse(err, "property.inspections.[id].GET");
  }
}

/** Record conditions, sign and complete. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, InspectionPatch);
    if (!body.ok) return body.res;
    return NextResponse.json({ inspection: await updateInspection(scope.dataId, id, body.data) });
  } catch (err) {
    return propertyErrorResponse(err, "property.inspections.[id].PATCH");
  }
}
