import { NextResponse, type NextRequest } from "next/server";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";
import { listLots } from "@/lib/manufacturing/lots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/manufacturing/lots?product=&location=&q=&in_stock=1&expiring_days= */
export async function GET(req: NextRequest) {
  const g = await mfgGuard(req, { edit: false, bucket: "lots" });
  if (!g.ok) return g.res;
  try {
    const sp = req.nextUrl.searchParams;
    const exp = sp.get("expiring_days");
    const lots = await listLots(g.scope.dataId, { productId: sp.get("product"), locationId: sp.get("location"), q: sp.get("q"), inStock: sp.get("in_stock") === "1", expiringDays: exp !== null && /^\d+$/.test(exp) ? Number(exp) : null, limit: Number(sp.get("limit")) || 200 });
    return NextResponse.json({ lots });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.lots.GET");
  }
}
