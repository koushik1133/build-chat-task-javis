import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { OwnershipInput } from "@/lib/property/pure";
import { setOwnership } from "@/lib/property/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Replace who owns a property and their shares (at most 100% in total). */
export async function PUT(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, OwnershipInput);
    if (!body.ok) return body.res;
    const owners = await setOwnership(scope.dataId, id, body.data);
    await recordAudit(scope, { action: "property.ownership", entity: "prop_property", entityId: id, after: { owners: body.data.owners.length }, req });
    return NextResponse.json({ owners });
  } catch (err) {
    return propertyErrorResponse(err, "property.properties.[id].owners.PUT");
  }
}
