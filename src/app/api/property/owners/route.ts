import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { OwnerInput } from "@/lib/property/pure";
import { createOwner, listOwners } from "@/lib/property/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/property/owners */
export async function GET() {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    return NextResponse.json({ owners: await listOwners(scope.dataId) });
  } catch (err) {
    return propertyErrorResponse(err, "property.owners.GET");
  }
}

/** POST /api/property/owners */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, OwnerInput);
    if (!body.ok) return body.res;
    const owner = await createOwner(scope.dataId, body.data);
    await recordAudit(scope, { action: "property_owner.create", entity: "prop_owner", entityId: owner.id, after: { name: owner.name }, req });
    return NextResponse.json({ owner }, { status: 201 });
  } catch (err) {
    return propertyErrorResponse(err, "property.owners.POST");
  }
}
