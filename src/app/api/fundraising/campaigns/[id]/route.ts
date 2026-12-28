import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { CampaignPatchSchema, getCampaign, listMatches, updateCampaign } from "@/lib/fundraising/campaigns";
import { listPages } from "@/lib/fundraising/pages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/fundraising/campaigns/[id] — campaign, sponsors (matches) and supporter pages ranked. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const id = await paramId(ctx);
    const campaign = await getCampaign(scope.dataId, id);
    if (!campaign) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const [matches, pages] = await Promise.all([listMatches(scope.dataId, id), listPages(scope.dataId, id, campaign.currency)]);
    pages.sort((a, b) => b.progress.raised_minor - a.progress.raised_minor);
    return NextResponse.json({ campaign, matches, pages });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.campaign.GET");
  }
}

/** PATCH /api/fundraising/campaigns/[id] */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, CampaignPatchSchema);
    if (!body.ok) return body.res;
    const before = await getCampaign(scope.dataId, id);
    if (!before) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const campaign = await updateCampaign(scope.dataId, id, body.data);
    await recordAudit(scope, { action: "fund_campaign.update", entity: "fund_campaign", entityId: id, before: { status: before.status, goal_minor: before.goal_minor, title: before.title }, after: { status: campaign.status, goal_minor: campaign.goal_minor, title: campaign.title }, req });
    return NextResponse.json({ campaign });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.campaign.PATCH");
  }
}
