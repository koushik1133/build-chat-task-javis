import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { ConnectSchema, connectBank, feedOptions, listFeeds, listInstitutions } from "@/lib/bankfeeds/feeds";
import { ledgerErrorResponse, requireOwnerAdmin } from "@/lib/ledger/http";
import { parseBody } from "@/lib/money/http";
import { rateLimitAsync } from "@/lib/request-limits";
import { requireStepUp, stepUpErrorResponse } from "@/lib/security/step-up";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET — connected banks, their accounts, and what can be connected here. Tokens are never returned. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "billing" });
    const [feeds, institutions] = await Promise.all([listFeeds(scope.dataId), listInstitutions()]);
    return NextResponse.json({ feeds, institutions, options: feedOptions() });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.bank.feeds.GET");
  }
}

/** POST { institution_id, public_token? } — connect a bank. Owner or admin, with a fresh confirmation. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const denied = requireOwnerAdmin(scope.role);
    if (denied) return denied;
    if (!(await rateLimitAsync(`bankfeeds:connect:${scope.dataId}`, 10, 3_600_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const body = await parseBody(req, ConnectSchema, 8_192);
    if (!body.ok) return body.res;
    await requireStepUp(scope, "bank_details");
    const feed = await connectBank(scope.dataId, body.data, scope.userId);
    void recordAudit(scope, { action: "ledger.bank_feed_connected", entity: "bank_feed", entityId: feed.id, after: { institution: feed.institution_name, provider: feed.provider }, req });
    return NextResponse.json({ feed }, { status: 201 });
  } catch (err) {
    return stepUpErrorResponse(err) ?? ledgerErrorResponse(err, "ledger.bank.feeds.POST");
  }
}
