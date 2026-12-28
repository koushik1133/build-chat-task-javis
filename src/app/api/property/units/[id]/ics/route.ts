import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { propertyErrorResponse } from "@/lib/property/http";
import { rotateIcsLink } from "@/lib/property/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** New calendar link for other booking sites. The old link stops working. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const url = await rotateIcsLink(scope.dataId, id);
    await recordAudit(scope, { action: "property_unit.ics_link", entity: "prop_unit", entityId: id, after: { rotated: true }, req });
    return NextResponse.json({ url }, { status: 201 });
  } catch (err) {
    return propertyErrorResponse(err, "property.units.[id].ics.POST");
  }
}
