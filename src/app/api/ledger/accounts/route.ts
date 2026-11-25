import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { AccountInputSchema, accountsWithBalances, createAccount } from "@/lib/ledger/accounts";
import { ledgerErrorResponse } from "@/lib/ledger/http";
import { isYmd } from "@/lib/ledger/types";
import { parseBody } from "@/lib/money/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/ledger/accounts?as_of=YYYY-MM-DD&archived=1 — chart of accounts with base-currency balances. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing" });
    const asOf = req.nextUrl.searchParams.get("as_of");
    const accounts = await accountsWithBalances(scope.dataId, { asOf: asOf && isYmd(asOf) ? asOf : null, includeArchived: req.nextUrl.searchParams.get("archived") === "1" });
    return NextResponse.json({ accounts });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.accounts.GET");
  }
}

export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, AccountInputSchema);
    if (!body.ok) return body.res;
    const account = await createAccount(scope.dataId, body.data);
    void recordAudit(scope, { action: "ledger.account_created", entity: "ledger_account", entityId: account.id, after: { code: account.code, name: account.name, type: account.type }, req });
    return NextResponse.json({ account }, { status: 201 });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.accounts.POST");
  }
}
