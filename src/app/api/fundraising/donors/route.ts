import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { normaliseCursor, page, parseListParams } from "@/lib/public-api/pagination";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { listDonors, segmentCounts } from "@/lib/fundraising/donors";
import { DONOR_SEGMENTS, type DonorSegment } from "@/lib/fundraising/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/fundraising/donors?segment=&q=&cursor=&limit= — giving rollups with RFM segments. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const url = new URL(req.url);
    const list = parseListParams(url, { limit: 50 });
    if (list.badCursor) return NextResponse.json({ error: "invalid_cursor" }, { status: 400 });
    const segment = url.searchParams.get("segment");
    if (segment && !(DONOR_SEGMENTS as readonly string[]).includes(segment)) return NextResponse.json({ error: "invalid_segment" }, { status: 400 });
    const [rows, segments] = await Promise.all([listDonors(scope.dataId, { segment: (segment as DonorSegment | null) || null, q: list.q, cursor: list.cursor, limit: list.limit + 1 }), segmentCounts(scope.dataId)]);
    const pg = page(rows, list.limit, (r) => normaliseCursor({ created_at: r.updated_at, id: r.contact_id }));
    return NextResponse.json({ donors: pg.data, next_cursor: pg.next_cursor, segments });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.donors.GET");
  }
}
