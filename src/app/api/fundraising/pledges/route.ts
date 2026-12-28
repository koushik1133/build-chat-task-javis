import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { normaliseCursor, page, parseListParams } from "@/lib/public-api/pagination";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { PledgeInputSchema, createPledge, listPledges } from "@/lib/fundraising/pledges";
import { PLEDGE_STATUSES, type PledgeStatus } from "@/lib/fundraising/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/fundraising/pledges?status=&contact_id=&cursor=&limit= */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const url = new URL(req.url);
    const list = parseListParams(url, { limit: 50 });
    if (list.badCursor) return NextResponse.json({ error: "invalid_cursor" }, { status: 400 });
    const status = url.searchParams.get("status");
    if (status && !(PLEDGE_STATUSES as readonly string[]).includes(status)) return NextResponse.json({ error: "invalid_status" }, { status: 400 });
    const rows = await listPledges(scope.dataId, { status: (status as PledgeStatus | null) || null, contactId: url.searchParams.get("contact_id"), cursor: list.cursor, limit: list.limit + 1 });
    const pg = page(rows, list.limit, (r) => normaliseCursor({ created_at: r.created_at, id: r.id }));
    return NextResponse.json({ pledges: pg.data, next_cursor: pg.next_cursor });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.pledges.GET");
  }
}

/** POST /api/fundraising/pledges */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, PledgeInputSchema);
    if (!body.ok) return body.res;
    const pledge = await createPledge(scope.dataId, body.data, scope.userId);
    await recordAudit(scope, { action: "fund_pledge.create", entity: "fund_pledge", entityId: pledge.id, after: { total_minor: pledge.total_minor, currency: pledge.currency, schedule: pledge.schedule }, req });
    return NextResponse.json({ pledge }, { status: 201 });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.pledges.POST");
  }
}
