import { NextResponse, type NextRequest } from "next/server";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";
import { createProductionOrder, listProductionOrders, ProductionOrderInputSchema } from "@/lib/manufacturing/production";
import { costViewer, viewOrder } from "@/lib/manufacturing/visibility";
import { normaliseCursor, page, parseListParams } from "@/lib/public-api/pagination";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/manufacturing/orders?status=&open=1&product=&q=&cursor=&limit= (with shortage badges) */
export async function GET(req: NextRequest) {
  const g = await mfgGuard(req, { edit: false, bucket: "mo.list" });
  if (!g.ok) return g.res;
  try {
    const sp = req.nextUrl.searchParams;
    const list = parseListParams(req.nextUrl, { limit: 100 });
    if (list.badCursor) return NextResponse.json({ error: "invalid cursor" }, { status: 400 });
    const rows = await listProductionOrders(g.scope.dataId, { status: sp.get("status"), open: sp.get("open") === "1", productId: sp.get("product"), q: sp.get("q"), cursor: list.cursor, limit: list.limit + 1, withShortages: true });
    const pg = page(rows, list.limit, (r) => normaliseCursor({ created_at: r.created_at, id: r.id }));
    const viewer = await costViewer(g.scope);
    return NextResponse.json({ production_orders: pg.data.map((o) => viewOrder(o, viewer)), next_cursor: pg.next_cursor });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.orders.GET");
  }
}

export async function POST(req: NextRequest) {
  const g = await mfgGuard(req, { edit: true, bucket: "mo.write" });
  if (!g.ok) return g.res;
  try {
    const body = await parseBody(req, ProductionOrderInputSchema);
    if (!body.ok) return body.res;
    const production_order = await createProductionOrder(g.scope.dataId, body.data, g.scope.userId);
    void recordAudit({ dataId: g.scope.dataId, userId: g.scope.userId }, { action: "production_order.created", entity: "production_order", entityId: production_order.id, after: { number: production_order.number, qty_planned: production_order.qty_planned }, req });
    return NextResponse.json({ production_order: viewOrder(production_order, await costViewer(g.scope)) }, { status: 201 });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.orders.POST");
  }
}
