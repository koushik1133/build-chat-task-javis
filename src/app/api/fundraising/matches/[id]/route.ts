import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { MatchPatchSchema, updateMatch } from "@/lib/fundraising/campaigns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PATCH /api/fundraising/matches/[id] — rename, change cap (never below what is already matched), pause or end. */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, MatchPatchSchema);
    if (!body.ok) return body.res;
    const match = await updateMatch(scope.dataId, id, body.data);
    await recordAudit(scope, { action: "fund_match.update", entity: "fund_match", entityId: id, after: { ...body.data }, req });
    return NextResponse.json({ match });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.match.PATCH");
  }
}
