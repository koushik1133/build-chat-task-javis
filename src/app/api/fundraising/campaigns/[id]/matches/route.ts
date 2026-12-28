import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { MatchInputSchema, createMatch } from "@/lib/fundraising/campaigns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/fundraising/campaigns/[id]/matches — add a matching sponsor { sponsor_name, ratio_bp, cap_minor }. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, MatchInputSchema);
    if (!body.ok) return body.res;
    const match = await createMatch(scope.dataId, id, body.data);
    await recordAudit(scope, { action: "fund_match.create", entity: "fund_match", entityId: match.id, after: { campaign_id: id, sponsor: match.sponsor_name, ratio_bp: match.ratio_bp, cap_minor: match.cap_minor }, req });
    return NextResponse.json({ match }, { status: 201 });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.matches.POST");
  }
}
