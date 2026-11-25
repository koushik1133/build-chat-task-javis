import { NextResponse } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { queryOne } from "@/lib/dsql";
import { orgSlugFor } from "@/lib/memberships/plans";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { segmentCounts } from "@/lib/fundraising/donors";
import { donationTotals } from "@/lib/fundraising/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/fundraising/summary — header numbers for the fundraising page. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const [all, last30, segments, recurring, pledges, org_slug] = await Promise.all([
      donationTotals(scope.dataId),
      donationTotals(scope.dataId, since),
      segmentCounts(scope.dataId),
      queryOne<{ active: string; failing: string }>(
        `SELECT SUM(CASE WHEN status IN ('active', 'past_due') THEN 1 ELSE 0 END) AS active, SUM(CASE WHEN status = 'past_due' THEN 1 ELSE 0 END) AS failing FROM fund_recurring_gifts WHERE user_id = $1`,
        [scope.dataId]
      ),
      queryOne<{ open: string; overdue: string }>(`SELECT SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open, SUM(CASE WHEN status = 'overdue' THEN 1 ELSE 0 END) AS overdue FROM fund_pledges WHERE user_id = $1`, [scope.dataId]),
      orgSlugFor(scope.dataId),
    ]);
    return NextResponse.json({
      totals: all,
      last_30_days: last30,
      donors: Object.values(segments).reduce((a, b) => a + b, 0),
      segments,
      recurring: { active: Number(recurring?.active ?? 0), failing: Number(recurring?.failing ?? 0) },
      pledges: { open: Number(pledges?.open ?? 0), overdue: Number(pledges?.overdue ?? 0) },
      org_slug,
    });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.summary.GET");
  }
}
