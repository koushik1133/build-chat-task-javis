import { NextResponse, type NextRequest } from "next/server";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { AssetInputSchema, createAsset, listAssets } from "@/lib/assets/assets";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";
import { normaliseCursor, page, parseListParams } from "@/lib/public-api/pagination";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/assets?status=&category=&q=&cursor=&limit= */
export async function GET(req: NextRequest) {
  const g = await mfgGuard(req, { edit: false, bucket: "asset.list" });
  if (!g.ok) return g.res;
  try {
    const sp = req.nextUrl.searchParams;
    const list = parseListParams(req.nextUrl, { limit: 100 });
    if (list.badCursor) return NextResponse.json({ error: "invalid cursor" }, { status: 400 });
    const rows = await listAssets(g.scope.dataId, { status: sp.get("status"), category: sp.get("category"), q: sp.get("q"), cursor: list.cursor, limit: list.limit + 1 });
    const pg = page(rows, list.limit, (r) => normaliseCursor({ created_at: r.created_at, id: r.id }));
    return NextResponse.json({ assets: pg.data, next_cursor: pg.next_cursor });
  } catch (err) {
    return mfgErrorResponse(err, "assets.GET");
  }
}

export async function POST(req: NextRequest) {
  const g = await mfgGuard(req, { edit: true, bucket: "asset.write" });
  if (!g.ok) return g.res;
  try {
    const body = await parseBody(req, AssetInputSchema);
    if (!body.ok) return body.res;
    const asset = await createAsset(g.scope.dataId, body.data, g.scope.userId);
    void recordAudit({ dataId: g.scope.dataId, userId: g.scope.userId }, { action: "asset.created", entity: "asset", entityId: asset.id, after: { code: asset.code, cost_minor: asset.cost_minor }, req });
    return NextResponse.json({ asset }, { status: 201 });
  } catch (err) {
    return mfgErrorResponse(err, "assets.POST");
  }
}
