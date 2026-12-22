import { NextResponse, type NextRequest } from "next/server";
import { decodeCursor } from "@/lib/public-api/pagination";
import { actorOf, parseBody, posError, posScope, posWriteLimit, NO_STORE } from "@/lib/pos/http";
import { CompleteSaleSchema, completeSale, listSales, SALE_STATUSES } from "@/lib/pos/sales";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/pos/sales?status=&register_id=&session_id=&q=&limit=&cursor= */
export async function GET(req: NextRequest) {
  try {
    const scope = await posScope(false);
    const sp = req.nextUrl.searchParams;
    const status = sp.get("status");
    const sales = await listSales(scope.dataId, {
      status: (SALE_STATUSES as readonly string[]).includes(status ?? "") ? (status as (typeof SALE_STATUSES)[number]) : null,
      registerId: sp.get("register_id"),
      sessionId: sp.get("session_id"),
      q: sp.get("q"),
      limit: Number(sp.get("limit")) || 50,
      cursor: decodeCursor(sp.get("cursor")),
    });
    return NextResponse.json({ sales }, { headers: NO_STORE });
  } catch (err) {
    return posError(err, "pos.sales.GET");
  }
}

/**
 * POST /api/pos/sales — complete a sale (idempotent on client_uuid; offline
 * replays return the stored sale with 200 and `duplicate: true`).
 */
export async function POST(req: NextRequest) {
  try {
    const scope = await posScope(true);
    const limited = await posWriteLimit(scope, "sales");
    if (limited) return limited;
    const body = await parseBody(req, CompleteSaleSchema, 128_000);
    if (!body.ok) return body.res;
    const result = await completeSale(scope.dataId, actorOf(scope, req), body.data);
    // A gift card's code is in this response and is shown once: never stored by a cache.
    return NextResponse.json(result, { status: result.duplicate ? 200 : 201, headers: NO_STORE });
  } catch (err) {
    return posError(err, "pos.sales.POST");
  }
}
