import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { RentPayment } from "@/lib/property/pure";
import { recordRentPayment } from "@/lib/property/rent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Money received by bank or cash against a charge (part payments allowed). */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, RentPayment);
    if (!body.ok) return body.res;
    const charge = await recordRentPayment(scope.dataId, body.data);
    await recordAudit(scope, { action: "rent_payment.record", entity: "prop_charge", entityId: charge.id, after: { amount_minor: body.data.amount_minor, method: body.data.method }, req });
    return NextResponse.json({ charge }, { status: 201 });
  } catch (err) {
    return propertyErrorResponse(err, "property.payments.POST");
  }
}
