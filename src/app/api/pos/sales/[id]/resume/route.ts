import { NextResponse, type NextRequest } from "next/server";
import { paramId, posError, posScope } from "@/lib/pos/http";
import { resumeSale } from "@/lib/pos/sales";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST — load a parked cart back into the till (it stays parked until completed or discarded). */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await posScope(true);
    return NextResponse.json({ parked: await resumeSale(scope.dataId, await paramId(ctx)) });
  } catch (err) {
    return posError(err, "pos.sales.id.resume.POST");
  }
}
