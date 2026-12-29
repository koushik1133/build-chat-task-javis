import { NextResponse, type NextRequest } from "next/server";
import { actorOf, paramId, parseBody, posError, posScope, posWriteLimit } from "@/lib/pos/http";
import { VoidSaleSchema, voidSaleWithCards } from "@/lib/pos/sales";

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
    return NextResponse.json(await voidSaleWithCards(scope.dataId, actorOf(scope, req), await paramId(ctx), body.data), { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return posError(err, "pos.sales.id.void.POST");
  }
}
