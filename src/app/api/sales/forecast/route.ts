import { NextResponse, type NextRequest } from "next/server";
import { forecastReport } from "@/lib/sales/forecast";
import { salesError, salesScope } from "@/lib/sales/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const s = await salesScope(false);
  if (!s.ok) return s.res;
  try {
    const p = new URL(req.url).searchParams;
    return NextResponse.json(await forecastReport(s.scope.dataId, { pipeline_id: p.get("pipeline_id")?.slice(0, 100) || null, window_days: Number(p.get("window_days")) || undefined }));
  } catch (err) {
    return salesError(err, "sales.forecast.GET");
  }
}
