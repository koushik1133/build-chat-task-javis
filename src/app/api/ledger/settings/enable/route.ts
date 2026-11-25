import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { EnableSchema, getLedgerSettings, listAccounts, setBookkeeping } from "@/lib/ledger/accounts";
import { ledgerErrorResponse, requireOwnerAdmin } from "@/lib/ledger/http";
import { parseBody } from "@/lib/money/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/ledger/settings/enable — bookkeeping switch, base currency, start date. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "billing" });
    const [settings, accounts] = await Promise.all([getLedgerSettings(scope.dataId), listAccounts(scope.dataId)]);
    return NextResponse.json({ settings, account_count: accounts.length });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.settings.GET");
  }
}

/** POST { enabled, base_currency?, start_date? } — turning it on seeds the chart of accounts. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const denied = requireOwnerAdmin(scope.role);
    if (denied) return denied;
    const body = await parseBody(req, EnableSchema);
    if (!body.ok) return body.res;
    const before = await getLedgerSettings(scope.dataId);
    const settings = await setBookkeeping(scope.dataId, body.data, scope.userId);
    void recordAudit(scope, { action: settings.enabled ? "ledger.enabled" : "ledger.disabled", entity: "ledger_settings", entityId: scope.dataId, before: { ...before }, after: { ...settings }, req });
    return NextResponse.json({ settings });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.settings.POST");
  }
}
