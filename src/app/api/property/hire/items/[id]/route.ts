import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { getHireItem, hireAvailability, updateHireItem } from "@/lib/property/hire";
import { HireItemPatch } from "@/lib/property/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** One item; with ?from=&to= how many are free. */
export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { id } = await ctx.params;
    const item = await getHireItem(scope.dataId, id);
    if (!item) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const from = new Date(req.nextUrl.searchParams.get("from") ?? "");
    const to = new Date(req.nextUrl.searchParams.get("to") ?? "");
    const range = !Number.isNaN(from.getTime()) && !Number.isNaN(to.getTime()) && to > from;
    return NextResponse.json({ item, free: range ? await hireAvailability(scope.dataId, id, from, to) : null });
  } catch (err) {
    return propertyErrorResponse(err, "property.hire.items.[id].GET");
  }
}

/** Update or archive an item. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, HireItemPatch);
    if (!body.ok) return body.res;
    const item = await updateHireItem(scope.dataId, id, body.data);
    await recordAudit(scope, { action: "hire_item.update", entity: "hire_item", entityId: id, after: { fields: Object.keys(body.data) }, req });
    return NextResponse.json({ item });
  } catch (err) {
    return propertyErrorResponse(err, "property.hire.items.[id].PATCH");
  }
}
