import { NextResponse, type NextRequest } from "next/server";
import { spendAnalytics } from "@/lib/spend/analytics";
import { spendContext, spendError } from "@/lib/spend/http";
import { isRealYmd } from "@/lib/spend/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/spend/analytics?from=YYYY-MM-DD&to=YYYY-MM-DD — approved spend by category / staff / project (default: last 90 days). */
export async function GET(req: NextRequest) {
  const s = await spendContext(req, { finance: true });
  if (!s.ok) return s.res;
  try {
    const sp = req.nextUrl.searchParams;
    const today = new Date().toISOString().slice(0, 10);
    const to = isRealYmd(sp.get("to")) ? (sp.get("to") as string) : today;
    const from = isRealYmd(sp.get("from")) ? (sp.get("from") as string) : new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
    if (to < from) return NextResponse.json({ error: "bad_request", detail: "to must not be before from" }, { status: 400 });
    return NextResponse.json({ analytics: await spendAnalytics(s.ctx.scope.dataId, { from, to }) });
  } catch (err) {
    return spendError(err, "spend.analytics.GET");
  }
}
