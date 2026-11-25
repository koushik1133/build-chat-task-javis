import { NextResponse, type NextRequest } from "next/server";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { BomInputSchema, createBom, listBoms } from "@/lib/manufacturing/boms";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";
import { normaliseCursor, page, parseListParams } from "@/lib/public-api/pagination";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/manufacturing/boms?product=&status=&q=&cursor=&limit= */
export async function GET(req: NextRequest) {
  const g = await mfgGuard(req, { edit: false, bucket: "bom.list" });
  if (!g.ok) return g.res;
  try {
    const sp = req.nextUrl.searchParams;
    const list = parseListParams(req.nextUrl, { limit: 100 });
    if (list.badCursor) return NextResponse.json({ error: "invalid cursor" }, { status: 400 });
    const rows = await listBoms(g.scope.dataId, { productId: sp.get("product"), status: sp.get("status"), q: sp.get("q"), cursor: list.cursor, limit: list.limit + 1 });
    const pg = page(rows, list.limit, (r) => normaliseCursor({ created_at: r.created_at, id: r.id }));
    return NextResponse.json({ boms: pg.data, next_cursor: pg.next_cursor });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.boms.GET");
  }
}

/** POST /api/manufacturing/boms — new draft BOM (next version for the product). */
export async function POST(req: NextRequest) {
  const g = await mfgGuard(req, { edit: true, bucket: "bom.write" });
  if (!g.ok) return g.res;
  try {
    const body = await parseBody(req, BomInputSchema, 256_000);
    if (!body.ok) return body.res;
    const bom = await createBom(g.scope.dataId, body.data, g.scope.userId);
    void recordAudit({ dataId: g.scope.dataId, userId: g.scope.userId }, { action: "bom.created", entity: "bom", entityId: bom.id, after: { product_id: bom.product_id, version: bom.version }, req });
    return NextResponse.json({ bom }, { status: 201 });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.boms.POST");
  }
}
