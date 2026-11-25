import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { CampaignSchema, createCampaign, listCampaigns } from "@/lib/reputation/campaigns";
import { reputationError } from "@/lib/reputation/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    return NextResponse.json({ campaigns: await listCampaigns(scope.dataId) });
  } catch (err) {
    return reputationError(err, "reputation.campaigns.GET");
  }
}

export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const body = await parseBody(req, CampaignSchema);
    if (!body.ok) return body.res;
    const campaign = await createCampaign(scope.dataId, body.data);
    await recordAudit(scope, { action: "review_campaign.create", entity: "review_campaign", entityId: campaign.id, after: body.data, req });
    return NextResponse.json({ campaign }, { status: 201 });
  } catch (err) {
    return reputationError(err, "reputation.campaigns.POST");
  }
}
