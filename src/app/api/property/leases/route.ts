import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { createLease, listLeases } from "@/lib/property/leasing";
import { LeaseInput } from "@/lib/property/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/property/leases?status=&unit_id= */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const sp = req.nextUrl.searchParams;
    return NextResponse.json({ leases: await listLeases(scope.dataId, { status: sp.get("status"), unitId: sp.get("unit_id"), contactId: sp.get("contact_id") }) });
  } catch (err) {
    return propertyErrorResponse(err, "property.leases.GET");
  }
}

/** Draft lease for a contact or an approved application. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, LeaseInput);
    if (!body.ok) return body.res;
    const lease = await createLease(scope.dataId, body.data, scope.userId);
    await recordAudit(scope, { action: "lease.create", entity: "prop_lease", entityId: lease.id, after: { number: lease.number, unit_id: lease.unit_id }, req });
    return NextResponse.json({ lease }, { status: 201 });
  } catch (err) {
    return propertyErrorResponse(err, "property.leases.POST");
  }
}
