import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { configureFeedAccount, MapSchema, syncFeedAccount } from "@/lib/bankfeeds/feeds";
import { ledgerErrorResponse, requireOwnerAdmin } from "@/lib/ledger/http";
import { paramId, parseBody } from "@/lib/money/http";
import { rateLimitAsync } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/** PATCH { account_id?, start_date?, auto_match?, paused? } — owner or admin. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const denied = requireOwnerAdmin(scope.role);
    if (denied) return denied;
    const body = await parseBody(req, MapSchema, 2_048);
    if (!body.ok) return body.res;
    const account = await configureFeedAccount(scope.dataId, await paramId(ctx), body.data);
    void recordAudit(scope, { action: "ledger.bank_feed_mapped", entity: "bank_feed_account", entityId: account.id, after: body.data, req });
    return NextResponse.json({ account });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.bank.feeds.account.PATCH");
  }
}

/** POST — fetch new lines now. */
export async function POST(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    if (!(await rateLimitAsync(`bankfeeds:sync:${scope.dataId}`, 20, 600_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const result = await syncFeedAccount(scope.dataId, await paramId(ctx), { actor: scope.userId });
    if (result.status === "busy") return NextResponse.json({ error: "busy", detail: "This account is already being updated" }, { status: 409 });
    if (result.status === "inactive") return NextResponse.json({ error: "inactive", detail: "Choose a ledger account for this bank account first" }, { status: 409 });
    return NextResponse.json({ result });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.bank.feeds.account.POST");
  }
}
