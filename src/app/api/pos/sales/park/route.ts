import { NextResponse, type NextRequest } from "next/server";
import { actorOf, parseBody, posError, posScope, posWriteLimit, NO_STORE } from "@/lib/pos/http";
import { listParkedSales, ParkSaleSchema, parkSale } from "@/lib/pos/sales";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/pos/sales/park?register_id= — parked carts. */
export async function GET(req: NextRequest) {
  try {
    const scope = await posScope(false);
    return NextResponse.json({ parked: await listParkedSales(scope.dataId, req.nextUrl.searchParams.get("register_id")) }, { headers: NO_STORE });
  } catch (err) {
    return posError(err, "pos.sales.park.GET");
  }
}

/** POST /api/pos/sales/park — put a cart aside. */
export async function POST(req: NextRequest) {
  try {
    const scope = await posScope(true);
    const limited = await posWriteLimit(scope, "park", 60);
    if (limited) return limited;
    const body = await parseBody(req, ParkSaleSchema, 128_000);
    if (!body.ok) return body.res;
    return NextResponse.json({ parked: await parkSale(scope.dataId, actorOf(scope, req), body.data) }, { status: 201 });
  } catch (err) {
    return posError(err, "pos.sales.park.POST");
  }
}
