import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { propertyErrorResponse } from "@/lib/property/http";
import { getCharge, waiveCharge } from "@/lib/property/rent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** One charge. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { id } = await ctx.params;
    const charge = await getCharge(scope.dataId, id);
    return charge ? NextResponse.json({ charge }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return propertyErrorResponse(err, "property.charges.[id].GET");
  }
}

/** Waive an unpaid charge (its invoice is voided). */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const charge = await waiveCharge(scope.dataId, id);
    await recordAudit(scope, { action: "rent_charge.waive", entity: "prop_charge", entityId: id, after: { amount_minor: charge.amount_minor }, req });
    return NextResponse.json({ charge });
  } catch (err) {
    return propertyErrorResponse(err, "property.charges.[id].DELETE");
  }
}
