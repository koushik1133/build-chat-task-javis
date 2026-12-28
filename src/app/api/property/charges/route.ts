import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { ManualCharge } from "@/lib/property/pure";
import { createManualCharge, listCharges } from "@/lib/property/rent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/property/charges?lease_id=&open=1 */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const sp = req.nextUrl.searchParams;
    return NextResponse.json({ charges: await listCharges(scope.dataId, { leaseId: sp.get("lease_id"), openOnly: sp.get("open") === "1" }) });
  } catch (err) {
    return propertyErrorResponse(err, "property.charges.GET");
  }
}

/** Charge a tenant for something other than rent. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, ManualCharge);
    if (!body.ok) return body.res;
    const charge = await createManualCharge(scope.dataId, body.data);
    await recordAudit(scope, { action: "rent_charge.create", entity: "prop_charge", entityId: charge.id, after: { kind: charge.kind, amount_minor: charge.amount_minor }, req });
    return NextResponse.json({ charge }, { status: 201 });
  } catch (err) {
    return propertyErrorResponse(err, "property.charges.POST");
  }
}
