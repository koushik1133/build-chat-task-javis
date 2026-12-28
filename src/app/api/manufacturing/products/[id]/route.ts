import { NextResponse, type NextRequest } from "next/server";
import { paramId, parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { getActiveBom, getProductFlags, ProductFlagsSchema, setProductFlags } from "@/lib/manufacturing/boms";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";
import { kitAvailabilityFor } from "@/lib/manufacturing/kits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/manufacturing/products/[id]?location= — kit / tracking flags, active BOM id and kit availability. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const g = await mfgGuard(req, { edit: false, bucket: "prod.flags" });
  if (!g.ok) return g.res;
  try {
    const id = await paramId(ctx);
    const flags = await getProductFlags(g.scope.dataId, id);
    if (!flags) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const bom = await getActiveBom(g.scope.dataId, id);
    const kit = flags.is_kit ? (await kitAvailabilityFor(g.scope.dataId, [id], req.nextUrl.searchParams.get("location"))).get(id) ?? null : null;
    return NextResponse.json({ product: { ...flags, active_bom_id: bom?.id ?? null, kit_available: kit } });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.products.GET");
  }
}

/** PATCH /api/manufacturing/products/[id] { is_kit?, tracking? } */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const g = await mfgGuard(req, { edit: true, bucket: "prod.flags.w" });
  if (!g.ok) return g.res;
  try {
    const body = await parseBody(req, ProductFlagsSchema);
    if (!body.ok) return body.res;
    const product = await setProductFlags(g.scope.dataId, await paramId(ctx), body.data);
    void recordAudit({ dataId: g.scope.dataId, userId: g.scope.userId }, { action: "product.manufacturing_flags", entity: "product", entityId: product.id, after: { ...product }, req });
    return NextResponse.json({ product });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.products.PATCH");
  }
}
