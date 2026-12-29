import { NextResponse, type NextRequest } from "next/server";
import { actorOf, paramId, parseBody, posError, posScope, posWriteLimit } from "@/lib/pos/http";
import { RefundSaleSchema, refundSale } from "@/lib/pos/sales";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST — { refund_id?, lines?: [{line, qty}], restock?, reason?, approval? } refund to the original tenders.
 * The same refund_id again answers 200 with the refund already recorded, after retrying any money marked `returned: false`.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await posScope(true);
    const limited = await posWriteLimit(scope, "refund", 30);
    if (limited) return limited;
    const body = await parseBody(req, RefundSaleSchema, 16_000);
    if (!body.ok) return body.res;
    const result = await refundSale(scope.dataId, actorOf(scope, req), await paramId(ctx), body.data);
    return NextResponse.json(result, { status: result.duplicate ? 200 : 201, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return posError(err, "pos.sales.id.refund.POST");
  }
}
