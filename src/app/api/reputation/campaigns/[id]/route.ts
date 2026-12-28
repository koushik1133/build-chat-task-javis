import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { CampaignPatchSchema, updateCampaign } from "@/lib/reputation/campaigns";
import { reputationError } from "@/lib/reputation/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const body = await parseBody(req, CampaignPatchSchema);
    if (!body.ok) return body.res;
    const id = await paramId(ctx);
    const campaign = await updateCampaign(scope.dataId, id, body.data);
    await recordAudit(scope, { action: "review_campaign.update", entity: "review_campaign", entityId: id, after: body.data, req });
    return NextResponse.json({ campaign });
  } catch (err) {
    return reputationError(err, "reputation.campaign.PATCH");
  }
}
