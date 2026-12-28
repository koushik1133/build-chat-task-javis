import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { PropertyInput } from "@/lib/property/pure";
import { createProperty, listProperties } from "@/lib/property/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/property/properties?archived=1 */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    return NextResponse.json({ properties: await listProperties(scope.dataId, { includeArchived: req.nextUrl.searchParams.get("archived") === "1" }) });
  } catch (err) {
    return propertyErrorResponse(err, "property.properties.GET");
  }
}

/** POST /api/property/properties */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, PropertyInput);
    if (!body.ok) return body.res;
    const property = await createProperty(scope.dataId, body.data, scope.userId);
    await recordAudit(scope, { action: "property.create", entity: "prop_property", entityId: property.id, after: { name: property.name }, req });
    return NextResponse.json({ property }, { status: 201 });
  } catch (err) {
    return propertyErrorResponse(err, "property.properties.POST");
  }
}
