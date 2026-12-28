import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { propertyErrorResponse } from "@/lib/property/http";
import { addDays, daysBetween, isYmd, ymd } from "@/lib/property/pure";
import { propertyReport } from "@/lib/property/reports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Occupancy, arrears and revenue per unit between two days (end exclusive). */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const sp = req.nextUrl.searchParams;
    const to = isYmd(sp.get("to")) ? (sp.get("to") as string) : addDays(ymd(new Date()), 1);
    const from = isYmd(sp.get("from")) ? (sp.get("from") as string) : addDays(to, -30);
    if (daysBetween(from, to) <= 0 || daysBetween(from, to) > 731) return NextResponse.json({ error: "invalid_range" }, { status: 400 });
    return NextResponse.json({ report: await propertyReport(scope.dataId, from, to) });
  } catch (err) {
    return propertyErrorResponse(err, "property.reports.GET");
  }
}
