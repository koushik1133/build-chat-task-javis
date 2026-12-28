import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { OwnerPatch } from "@/lib/property/pure";
import { updateOwner } from "@/lib/property/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Update or archive an owner. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, OwnerPatch);
    if (!body.ok) return body.res;
    const owner = await updateOwner(scope.dataId, id, body.data);
    await recordAudit(scope, { action: "property_owner.update", entity: "prop_owner", entityId: id, after: { fields: Object.keys(body.data) }, req });
    return NextResponse.json({ owner });
  } catch (err) {
    return propertyErrorResponse(err, "property.owners.[id].PATCH");
  }
}
