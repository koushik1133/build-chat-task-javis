import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { PosProductPatchSchema, updatePosProduct } from "@/lib/pos/catalog";
import { paramId, parseBody, posError, posSetupScope } from "@/lib/pos/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PATCH /api/pos/products/[id] — { barcode?, pos_quick_key?, pos_category? } */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await posSetupScope();
    const id = await paramId(ctx);
    const body = await parseBody(req, PosProductPatchSchema, 2_000);
    if (!body.ok) return body.res;
    const product = await updatePosProduct(scope.dataId, id, body.data);
    void recordAudit({ dataId: scope.dataId, userId: scope.userId }, { action: "pos.product.updated", entity: "product", entityId: id, after: body.data as Record<string, unknown>, req });
    return NextResponse.json({ product });
  } catch (err) {
    return posError(err, "pos.products.id.PATCH");
  }
}
