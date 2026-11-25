import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { formatParam, ledgerErrorResponse, today, ymdParam } from "@/lib/ledger/http";
import { balanceSheetTable, exportTable, getBalanceSheet } from "@/lib/ledger/reports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?as_of=&format= — retained earnings are computed from all income/expense up to the date. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing" });
    const report = await getBalanceSheet(scope.dataId, ymdParam(req, "as_of", today()));
    const format = formatParam(req);
    if (format !== "json") return exportTable(scope.dataId, balanceSheetTable(report), format);
    return NextResponse.json({ report });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.reports.balance-sheet");
  }
}
