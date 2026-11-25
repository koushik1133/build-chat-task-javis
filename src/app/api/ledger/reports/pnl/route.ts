import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { formatParam, ledgerErrorResponse, monthStart, today, ymdParam } from "@/lib/ledger/http";
import { exportTable, getProfitAndLoss, pnlTable } from "@/lib/ledger/reports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?from=&to=&format= — profit and loss with the previous equal period and budget columns. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing" });
    const t = today();
    const report = await getProfitAndLoss(scope.dataId, ymdParam(req, "from", monthStart(t)), ymdParam(req, "to", t));
    const format = formatParam(req);
    if (format !== "json") return exportTable(scope.dataId, pnlTable(report), format);
    return NextResponse.json({ report });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.reports.pnl");
  }
}
