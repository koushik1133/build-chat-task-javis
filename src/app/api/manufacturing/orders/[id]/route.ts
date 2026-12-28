import { NextResponse, type NextRequest } from "next/server";
import { paramId, parseBody } from "@/lib/money/http";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";
import { getProductionOrder, ProductionOrderPatchSchema, updateProductionOrder } from "@/lib/manufacturing/production";
import { costViewer, viewOrder } from "@/lib/manufacturing/visibility";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const g = await mfgGuard(req, { edit: false, bucket: "mo.get" });
  if (!g.ok) return g.res;
  try {
    const production_order = await getProductionOrder(g.scope.dataId, await paramId(ctx));
    if (!production_order) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ production_order: viewOrder(production_order, await costViewer(g.scope)) });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.orders.id.GET");
  }
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const g = await mfgGuard(req, { edit: true, bucket: "mo.write" });
  if (!g.ok) return g.res;
  try {
    const body = await parseBody(req, ProductionOrderPatchSchema);
    if (!body.ok) return body.res;
    return NextResponse.json({ production_order: viewOrder(await updateProductionOrder(g.scope.dataId, await paramId(ctx), body.data), await costViewer(g.scope)) });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.orders.id.PATCH");
  }
}
