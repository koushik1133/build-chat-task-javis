import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { normaliseCursor, page, parseListParams } from "@/lib/public-api/pagination";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { listRecurringGifts } from "@/lib/fundraising/recurring";
import { RECURRING_STATUSES, type RecurringStatus } from "@/lib/fundraising/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/fundraising/recurring?status=&failing=true&cursor=&limit= */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const url = new URL(req.url);
    const list = parseListParams(url, { limit: 50 });
    if (list.badCursor) return NextResponse.json({ error: "invalid_cursor" }, { status: 400 });
    const status = url.searchParams.get("status");
    if (status && !(RECURRING_STATUSES as readonly string[]).includes(status)) return NextResponse.json({ error: "invalid_status" }, { status: 400 });
    const rows = await listRecurringGifts(scope.dataId, { status: (status as RecurringStatus | null) || null, failing: url.searchParams.get("failing") === "true", cursor: list.cursor, limit: list.limit + 1 });
    const pg = page(rows, list.limit, (r) => normaliseCursor({ created_at: r.created_at, id: r.id }));
    return NextResponse.json({ recurring: pg.data, next_cursor: pg.next_cursor });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.recurring.GET");
  }
}
