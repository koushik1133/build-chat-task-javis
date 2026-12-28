import { NextResponse, type NextRequest } from "next/server";
import { actorOf, paramId, parseBody, posError, posScope, posWriteLimit } from "@/lib/pos/http";
import { VoidSaleSchema, voidSale } from "@/lib/pos/sales";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST — void a sale before its session closes (restocks, reverses tenders). Over the threshold needs a manager. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await posScope(true);
    const limited = await posWriteLimit(scope, "void", 30);
    if (limited) return limited;
    const body = await parseBody(req, VoidSaleSchema, 4_000);
    if (!body.ok) return body.res;
    return NextResponse.json({ sale: await voidSale(scope.dataId, actorOf(scope, req), await paramId(ctx), body.data) });
  } catch (err) {
    return posError(err, "pos.sales.id.void.POST");
  }
}
