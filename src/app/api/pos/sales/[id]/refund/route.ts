import { NextResponse, type NextRequest } from "next/server";
import { actorOf, paramId, parseBody, posError, posScope, posWriteLimit } from "@/lib/pos/http";
import { RefundSaleSchema, refundSale } from "@/lib/pos/sales";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST — { lines?: [{line, qty}], restock?, reason?, approval? } refund to the original tenders. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await posScope(true);
    const limited = await posWriteLimit(scope, "refund", 30);
    if (limited) return limited;
    const body = await parseBody(req, RefundSaleSchema, 16_000);
    if (!body.ok) return body.res;
    return NextResponse.json(await refundSale(scope.dataId, actorOf(scope, req), await paramId(ctx), body.data), { status: 201 });
  } catch (err) {
    return posError(err, "pos.sales.id.refund.POST");
  }
}
