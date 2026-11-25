import { NextResponse, type NextRequest } from "next/server";
import { paramId } from "@/lib/money/http";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";
import { findLotsByCode, traceLot } from "@/lib/manufacturing/lots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/manufacturing/lots/[id]/trace — where-from / where-used / recall list. `[id]` may be a lot id or a lot code. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const g = await mfgGuard(req, { edit: false, bucket: "lots.trace", limit: 60 });
  if (!g.ok) return g.res;
  try {
    const key = decodeURIComponent(await paramId(ctx));
    let trace = await traceLot(g.scope.dataId, key);
    if (!trace) {
      const byCode = await findLotsByCode(g.scope.dataId, key);
      if (byCode.length > 0) trace = await traceLot(g.scope.dataId, byCode[0].id);
    }
    if (!trace) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ trace });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.lots.trace.GET");
  }
}
