import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { formatParam, ledgerErrorResponse, monthStart, today, ymdParam } from "@/lib/ledger/http";
import { cashFlowTable, exportTable, getCashFlow } from "@/lib/ledger/reports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?from=&to=&format= — direct-method cash flow from bank and clearing accounts. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing" });
    const t = today();
    const report = await getCashFlow(scope.dataId, ymdParam(req, "from", monthStart(t)), ymdParam(req, "to", t));
    const format = formatParam(req);
    if (format !== "json") return exportTable(scope.dataId, cashFlowTable(report), format);
    return NextResponse.json({ report });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.reports.cash-flow");
  }
}
