import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { propertyErrorResponse } from "@/lib/property/http";
import { tenantStatement } from "@/lib/property/rent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** The tenant's account: charges, payments and running balance. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { id } = await ctx.params;
    return NextResponse.json({ statement: await tenantStatement(scope.dataId, id) });
  } catch (err) {
    return propertyErrorResponse(err, "property.leases.[id].statement.GET");
  }
}
