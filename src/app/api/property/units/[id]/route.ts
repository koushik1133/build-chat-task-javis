import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { UnitPatch } from "@/lib/property/pure";
import { requireUnit, updateUnit } from "@/lib/property/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** One unit. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { id } = await ctx.params;
    return NextResponse.json({ unit: await requireUnit(scope.dataId, id) });
  } catch (err) {
    return propertyErrorResponse(err, "property.units.[id].GET");
  }
}

/** Update or archive a unit. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, UnitPatch);
    if (!body.ok) return body.res;
    const unit = await updateUnit(scope.dataId, id, body.data);
    await recordAudit(scope, { action: "property_unit.update", entity: "prop_unit", entityId: id, after: { fields: Object.keys(body.data) }, req });
    return NextResponse.json({ unit });
  } catch (err) {
    return propertyErrorResponse(err, "property.units.[id].PATCH");
  }
}
