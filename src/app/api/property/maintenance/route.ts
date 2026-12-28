import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { createMaintenance, listMaintenance } from "@/lib/property/maintenance";
import { MaintenanceInput } from "@/lib/property/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/property/maintenance?status=open */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const sp = req.nextUrl.searchParams;
    return NextResponse.json({ requests: await listMaintenance(scope.dataId, { status: sp.get("status"), propertyId: sp.get("property_id") }) });
  } catch (err) {
    return propertyErrorResponse(err, "property.maintenance.GET");
  }
}

/** Log a repair. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, MaintenanceInput);
    if (!body.ok) return body.res;
    const request = await createMaintenance(scope.dataId, body.data, scope.userId);
    await recordAudit(scope, { action: "maintenance.create", entity: "prop_maintenance", entityId: request.id, after: { title: request.title }, req });
    return NextResponse.json({ request }, { status: 201 });
  } catch (err) {
    return propertyErrorResponse(err, "property.maintenance.POST");
  }
}
