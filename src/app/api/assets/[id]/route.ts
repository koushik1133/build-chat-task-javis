import { NextResponse, type NextRequest } from "next/server";
import { paramId, parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { AssetPatchSchema, getAsset, updateAsset } from "@/lib/assets/assets";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/assets/[id] — id or asset code. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const g = await mfgGuard(req, { edit: false, bucket: "asset.get" });
  if (!g.ok) return g.res;
  try {
    const asset = await getAsset(g.scope.dataId, decodeURIComponent(await paramId(ctx)));
    if (!asset) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ asset });
  } catch (err) {
    return mfgErrorResponse(err, "assets.id.GET");
  }
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const g = await mfgGuard(req, { edit: true, bucket: "asset.write" });
  if (!g.ok) return g.res;
  try {
    const body = await parseBody(req, AssetPatchSchema);
    if (!body.ok) return body.res;
    const asset = await updateAsset(g.scope.dataId, await paramId(ctx), body.data);
    void recordAudit({ dataId: g.scope.dataId, userId: g.scope.userId }, { action: "asset.updated", entity: "asset", entityId: asset.id, after: { ...body.data }, req });
    return NextResponse.json({ asset });
  } catch (err) {
    return mfgErrorResponse(err, "assets.id.PATCH");
  }
}
