import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { isCalendarDate } from "@/lib/date-param";
import { financeErrorResponse } from "@/lib/finance/http";
import { productSales, productSalesCsv, reorderPace } from "@/lib/inventory/product-sales";
import { rateLimitAsync } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/inventory/product-sales?from=YYYY-MM-DD&to=YYYY-MM-DD — sales by product (last 30 days without dates).
 * `format=csv` downloads it. `view=pace` answers only the days of stock left by product id, for the reorder list.
 */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing" });
    const rl = await rateLimitAsync(`product-sales:${scope.dataId}`, 30, 60_000);
    if (!rl.allowed) return NextResponse.json({ error: "rate_limited", detail: "Too many requests. Wait a minute and try again." }, { status: 429 });
    const sp = req.nextUrl.searchParams;
    const headers = { "cache-control": "private, no-store" };
    if (sp.get("view") === "pace") return NextResponse.json({ days_left: await reorderPace(scope.dataId) }, { headers });
    const from = sp.get("from") || null;
    const to = sp.get("to") || null;
    if ((from && !isCalendarDate(from)) || (to && !isCalendarDate(to))) return NextResponse.json({ error: "bad_request", detail: "Enter real dates." }, { status: 400 });
    const out = await productSales(scope.dataId, { from, to });
    if (!out.ok) return NextResponse.json({ error: "bad_request", detail: out.detail }, { status: 400 });
    if (sp.get("format") === "csv") {
      return new NextResponse(productSalesCsv(out.report), {
        headers: { ...headers, "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="product-sales-${out.report.from}_${out.report.to}.csv"` },
      });
    }
    return NextResponse.json({ report: out.report }, { headers });
  } catch (err) {
    return financeErrorResponse(err, "inventory.product-sales.GET");
  }
}
