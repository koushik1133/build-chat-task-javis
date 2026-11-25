import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { UnitInput } from "@/lib/property/pure";
import { createUnit, listUnits } from "@/lib/property/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/property/units?property_id=&archived=1 */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const sp = req.nextUrl.searchParams;
    return NextResponse.json({ units: await listUnits(scope.dataId, { propertyId: sp.get("property_id"), includeArchived: sp.get("archived") === "1" }) });
  } catch (err) {
    return propertyErrorResponse(err, "property.units.GET");
  }
}

/** POST /api/property/units */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, UnitInput);
    if (!body.ok) return body.res;
    const unit = await createUnit(scope.dataId, body.data);
    await recordAudit(scope, { action: "property_unit.create", entity: "prop_unit", entityId: unit.id, after: { name: unit.name, property_id: unit.property_id }, req });
    return NextResponse.json({ unit }, { status: 201 });
  } catch (err) {
    return propertyErrorResponse(err, "property.units.POST");
  }
}
