import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { createHireItem, listHireItems } from "@/lib/property/hire";
import { HireItemInput } from "@/lib/property/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Vehicles and equipment for hire. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    return NextResponse.json({ items: await listHireItems(scope.dataId, { includeArchived: req.nextUrl.searchParams.get("archived") === "1" }) });
  } catch (err) {
    return propertyErrorResponse(err, "property.hire.items.GET");
  }
}

/** Add an item. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, HireItemInput);
    if (!body.ok) return body.res;
    const item = await createHireItem(scope.dataId, body.data);
    await recordAudit(scope, { action: "hire_item.create", entity: "hire_item", entityId: item.id, after: { name: item.name }, req });
    return NextResponse.json({ item }, { status: 201 });
  } catch (err) {
    return propertyErrorResponse(err, "property.hire.items.POST");
  }
}
