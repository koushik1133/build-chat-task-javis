import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { createGiftAidClaim, giftAidSummary } from "@/lib/fundraising/gift-aid";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/fundraising/gift-aid — eligible unclaimed total, ineligible reasons, past claims. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    return NextResponse.json(await giftAidSummary(scope.dataId));
  } catch (err) {
    return fundErrorResponse(err, "fundraising.giftaid.GET");
  }
}

/** POST /api/fundraising/gift-aid — batch eligible gifts into a draft claim. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { claim } = await createGiftAidClaim(scope.dataId, scope.userId);
    await recordAudit(scope, { action: "fund_gift_aid.claim", entity: "fund_gift_aid_claim", entityId: claim.id, after: { donations: claim.donation_count, total_minor: claim.total_minor, claim_value_minor: claim.claim_value_minor }, req });
    return NextResponse.json({ claim }, { status: 201 });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.giftaid.POST");
  }
}
