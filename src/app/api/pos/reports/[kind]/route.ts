import { NextResponse, type NextRequest } from "next/server";
import { posError, posScope, NO_STORE } from "@/lib/pos/http";
import { salesSummary } from "@/lib/pos/reports";
import { xReport, zReport } from "@/lib/pos/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/pos/reports/x?session_id=   mid-session X report
 * GET /api/pos/reports/z?session_id=   closing Z report (closed sessions only)
 * GET /api/pos/reports/summary?from=&to=&register_id=&tz=   sales by tender / staff / hour
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ kind: string }> }) {
  try {
    const scope = await posScope(false);
    const { kind } = await ctx.params;
    const sp = req.nextUrl.searchParams;
    if (kind === "x" || kind === "z") {
      const sessionId = sp.get("session_id");
      if (!sessionId) return NextResponse.json({ error: "invalid_query", detail: "session_id is required" }, { status: 400 });
      const report = kind === "x" ? await xReport(scope.dataId, sessionId) : await zReport(scope.dataId, sessionId);
      return NextResponse.json({ report }, { headers: NO_STORE });
    }
    if (kind === "summary") {
      const to = sp.get("to") ? new Date(String(sp.get("to"))) : new Date();
      const from = sp.get("from") ? new Date(String(sp.get("from"))) : new Date(to.getTime() - 7 * 86_400_000);
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to || to.getTime() - from.getTime() > 400 * 86_400_000) {
        return NextResponse.json({ error: "invalid_query", detail: "from/to must be ISO dates, from before to, at most 400 days apart" }, { status: 400 });
      }
      return NextResponse.json({ summary: await salesSummary(scope.dataId, { from, to, registerId: sp.get("register_id"), timezone: sp.get("tz") }) }, { headers: NO_STORE });
    }
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return posError(err, "pos.reports.GET");
  }
}
