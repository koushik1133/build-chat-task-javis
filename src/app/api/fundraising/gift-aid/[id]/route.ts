import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { claimCsv, discardClaim, markClaimSubmitted } from "@/lib/fundraising/gift-aid";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/fundraising/gift-aid/[id] — the HMRC donations schedule as CSV. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const id = await paramId(ctx);
    const { claim, csv } = await claimCsv(scope.dataId, id);
    return new Response(csv, {
      status: 200,
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="gift-aid-${claim.created_at.slice(0, 10)}-${id.slice(0, 8)}.csv"`, "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.giftaid.csv");
  }
}

const Body = z.object({ action: z.enum(["submit", "discard"]) }).strict();

/** POST /api/fundraising/gift-aid/[id] { action: submit | discard } */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    if (body.data.action === "discard") {
      await discardClaim(scope.dataId, id);
      await recordAudit(scope, { action: "fund_gift_aid.discard", entity: "fund_gift_aid_claim", entityId: id, req });
      return NextResponse.json({ ok: true });
    }
    const claim = await markClaimSubmitted(scope.dataId, id);
    await recordAudit(scope, { action: "fund_gift_aid.submit", entity: "fund_gift_aid_claim", entityId: id, after: { status: claim.status }, req });
    return NextResponse.json({ claim });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.giftaid.POST");
  }
}
