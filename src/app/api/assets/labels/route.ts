import { NextResponse, type NextRequest } from "next/server";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";
import { listAssets } from "@/lib/assets/assets";
import { buildAssetLabelsPdf } from "@/lib/assets/label";
import { pdfResponse } from "@/lib/pdf/documents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/assets/labels?ids=a,b,c — one label page per asset (all in-service assets when ids is omitted, max 200). */
export async function GET(req: NextRequest) {
  const g = await mfgGuard(req, { edit: false, bucket: "asset.labels", limit: 20 });
  if (!g.ok) return g.res;
  try {
    const ids = new Set((req.nextUrl.searchParams.get("ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 200));
    const all = await listAssets(g.scope.dataId, { limit: 500 });
    const picked = (ids.size > 0 ? all.filter((a) => ids.has(a.id) || ids.has(a.code)) : all.filter((a) => a.status !== "disposed")).slice(0, 200);
    if (picked.length === 0) return NextResponse.json({ error: "not_found", detail: "No assets to label" }, { status: 404 });
    return pdfResponse(buildAssetLabelsPdf(picked), "inline");
  } catch (err) {
    return mfgErrorResponse(err, "assets.labels.GET");
  }
}
