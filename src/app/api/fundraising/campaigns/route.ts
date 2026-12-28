import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { normaliseCursor, page, parseListParams } from "@/lib/public-api/pagination";
import { orgSlugFor } from "@/lib/memberships/plans";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { CampaignInputSchema, createCampaign, listCampaigns } from "@/lib/fundraising/campaigns";
import { CAMPAIGN_STATUSES, type CampaignStatus } from "@/lib/fundraising/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/fundraising/campaigns?status=&q=&cursor=&limit= — campaigns with progress. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const url = new URL(req.url);
    const list = parseListParams(url, { limit: 50 });
    if (list.badCursor) return NextResponse.json({ error: "invalid_cursor" }, { status: 400 });
    const status = url.searchParams.get("status");
    if (status && !(CAMPAIGN_STATUSES as readonly string[]).includes(status)) return NextResponse.json({ error: "invalid_status" }, { status: 400 });
    const [rows, org_slug] = await Promise.all([
      listCampaigns(scope.dataId, { status: (status as CampaignStatus | null) || null, q: list.q, cursor: list.cursor, limit: list.limit + 1 }),
      orgSlugFor(scope.dataId),
    ]);
    const pg = page(rows, list.limit, (r) => normaliseCursor({ created_at: r.created_at, id: r.id }));
    return NextResponse.json({ campaigns: pg.data, next_cursor: pg.next_cursor, org_slug });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.campaigns.GET");
  }
}

/** POST /api/fundraising/campaigns — create a campaign (draft unless status is given). */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, CampaignInputSchema);
    if (!body.ok) return body.res;
    const campaign = await createCampaign(scope.dataId, body.data, scope.userId);
    await recordAudit(scope, { action: "fund_campaign.create", entity: "fund_campaign", entityId: campaign.id, after: { slug: campaign.slug, title: campaign.title, goal_minor: campaign.goal_minor }, req });
    return NextResponse.json({ campaign }, { status: 201 });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.campaigns.POST");
  }
}
