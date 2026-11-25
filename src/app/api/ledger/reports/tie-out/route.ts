import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { formatParam, ledgerErrorResponse, monthStart, today, ymdParam } from "@/lib/ledger/http";
import { exportTable, getTieOut, tieOutTable } from "@/lib/ledger/reports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?from=&to= (tax window) — receivables, payables and tax tie-out against invoices, bills and the tax reports. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing" });
    const t = today();
    const report = await getTieOut(scope.dataId, { from: ymdParam(req, "from", monthStart(t)), to: ymdParam(req, "to", t) });
    const format = formatParam(req);
    if (format !== "json") return exportTable(scope.dataId, tieOutTable(report), format);
    return NextResponse.json({ report });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.reports.tie-out");
  }
}
