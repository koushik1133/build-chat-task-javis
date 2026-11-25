import { NextResponse, type NextRequest } from "next/server";
import { paramId, parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { BomPatchSchema, getBom, updateBom } from "@/lib/manufacturing/boms";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const g = await mfgGuard(req, { edit: false, bucket: "bom.get" });
  if (!g.ok) return g.res;
  try {
    const bom = await getBom(g.scope.dataId, await paramId(ctx));
    if (!bom) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ bom });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.boms.id.GET");
  }
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const g = await mfgGuard(req, { edit: true, bucket: "bom.write" });
  if (!g.ok) return g.res;
  try {
    const body = await parseBody(req, BomPatchSchema, 256_000);
    if (!body.ok) return body.res;
    const bom = await updateBom(g.scope.dataId, await paramId(ctx), body.data);
    void recordAudit({ dataId: g.scope.dataId, userId: g.scope.userId }, { action: "bom.updated", entity: "bom", entityId: bom.id, req });
    return NextResponse.json({ bom });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.boms.id.PATCH");
  }
}
