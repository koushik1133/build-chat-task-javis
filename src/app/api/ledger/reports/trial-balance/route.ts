import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { formatParam, ledgerErrorResponse, today, ymdParam } from "@/lib/ledger/http";
import { exportTable, getTrialBalance, trialBalanceTable } from "@/lib/ledger/reports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?as_of=YYYY-MM-DD&format=json|csv|pdf */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing" });
    const report = await getTrialBalance(scope.dataId, ymdParam(req, "as_of", today()));
    const format = formatParam(req);
    if (format !== "json") return exportTable(scope.dataId, trialBalanceTable(report), format);
    return NextResponse.json({ report });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.reports.trial-balance");
  }
}
