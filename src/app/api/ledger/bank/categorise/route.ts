import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { ledgerErrorResponse } from "@/lib/ledger/http";
import { CategoriseSchema, categoriseLine } from "@/lib/ledger/reconcile";
import { parseBody } from "@/lib/money/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST { line_id, account_id, tax_rate_id?, memo?, contact_id? } — post an entry for the line and match it. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, CategoriseSchema);
    if (!body.ok) return body.res;
    const result = await categoriseLine(scope.dataId, body.data, scope.userId);
    void recordAudit(scope, { action: "ledger.bank_categorised", entity: "bank_line", entityId: result.line.id, after: { entry_id: result.entry_id, account_id: body.data.account_id }, req });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.bank.categorise");
  }
}
