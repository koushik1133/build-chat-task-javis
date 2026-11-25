import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { PropertyPatch } from "@/lib/property/pure";
import { listOwnership, requireProperty, updateProperty } from "@/lib/property/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** One property with its owners. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { id } = await ctx.params;
    const property = await requireProperty(scope.dataId, id);
    return NextResponse.json({ property, owners: await listOwnership(scope.dataId, id) });
  } catch (err) {
    return propertyErrorResponse(err, "property.properties.[id].GET");
  }
}

/** Update or archive a property. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, PropertyPatch);
    if (!body.ok) return body.res;
    const property = await updateProperty(scope.dataId, id, body.data);
    await recordAudit(scope, { action: "property.update", entity: "prop_property", entityId: id, after: { fields: Object.keys(body.data) }, req });
    return NextResponse.json({ property });
  } catch (err) {
    return propertyErrorResponse(err, "property.properties.[id].PATCH");
  }
}
