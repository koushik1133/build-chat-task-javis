import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { ledgerErrorResponse } from "@/lib/ledger/http";
import { ImportSchema, importStatement, listStatements } from "@/lib/ledger/reconcile";
import { parseBody } from "@/lib/money/http";
import { rateLimitAsync } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing" });
    const statements = await listStatements(scope.dataId, { account_id: req.nextUrl.searchParams.get("account_id") });
    return NextResponse.json({ statements });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.bank.statements.GET");
  }
}

/** POST { account_id, csv, filename?, mapping?, date_order?, opening_minor?, closing_minor?, dry_run? } — CSV import, deduped per account. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const rl = await rateLimitAsync(`ledger:bank-import:${scope.dataId}`, 30, 60_000);
    if (!rl.allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const body = await parseBody(req, ImportSchema, 2_200_000);
    if (!body.ok) return body.res;
    const result = await importStatement(scope.dataId, body.data);
    if (result.statement) void recordAudit(scope, { action: "ledger.bank_imported", entity: "bank_statement", entityId: result.statement.id, after: { inserted: result.inserted, duplicates: result.duplicates, filename: body.data.filename ?? null }, req });
    return NextResponse.json({ result }, { status: result.statement ? 201 : 200 });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.bank.statements.POST");
  }
}
