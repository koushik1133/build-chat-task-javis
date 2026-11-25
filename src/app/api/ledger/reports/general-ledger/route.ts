import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { formatParam, ledgerErrorResponse, monthStart, today, ymdParam } from "@/lib/ledger/http";
import { exportTable, generalLedgerTable, getGeneralLedger } from "@/lib/ledger/reports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?account=<id or code>&from=&to=&format= — lines with a running balance. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing" });
    const account = req.nextUrl.searchParams.get("account")?.trim();
    if (!account || account.length > 100) return NextResponse.json({ error: "invalid_query", detail: "account is required" }, { status: 400 });
    const t = today();
    const report = await getGeneralLedger(scope.dataId, account, ymdParam(req, "from", monthStart(t)), ymdParam(req, "to", t));
    const format = formatParam(req);
    if (format !== "json") return exportTable(scope.dataId, generalLedgerTable(report), format);
    return NextResponse.json({ report });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.reports.general-ledger");
  }
}
