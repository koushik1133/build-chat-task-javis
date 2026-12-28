import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { createInspection, listInspections } from "@/lib/property/inspections";
import { InspectionInput } from "@/lib/property/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/property/inspections?unit_id=&lease_id= */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const sp = req.nextUrl.searchParams;
    return NextResponse.json({ inspections: await listInspections(scope.dataId, { unitId: sp.get("unit_id"), leaseId: sp.get("lease_id") }) });
  } catch (err) {
    return propertyErrorResponse(err, "property.inspections.GET");
  }
}

/** Start an inspection. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, InspectionInput);
    if (!body.ok) return body.res;
    return NextResponse.json({ inspection: await createInspection(scope.dataId, body.data, scope.userId) }, { status: 201 });
  } catch (err) {
    return propertyErrorResponse(err, "property.inspections.POST");
  }
}
