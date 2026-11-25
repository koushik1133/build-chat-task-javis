import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { refundDonation } from "@/lib/fundraising/donations";
import { listReceipts } from "@/lib/fundraising/receipts";
import { getDonation } from "@/lib/fundraising/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/fundraising/donations/[id] — the gift and its receipts. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const id = await paramId(ctx);
    const donation = await getDonation(scope.dataId, id);
    if (!donation) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const receipts = await listReceipts(scope.dataId, { donationId: id, limit: 20 });
    return NextResponse.json({ donation, receipts });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.donation.GET");
  }
}

const Action = z.object({ action: z.literal("refund"), reason: z.string().trim().max(300).nullable().optional() }).strict();

/** POST /api/fundraising/donations/[id] { action: "refund", reason? } — refunds through the provider, reverses matches, voids the receipt. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, Action);
    if (!body.ok) return body.res;
    const donation = await refundDonation(scope.dataId, id, body.data.reason ?? null);
    await recordAudit(scope, { action: "fund_donation.refund", entity: "fund_donation", entityId: id, after: { status: donation.status, total_minor: donation.total_minor, reason: body.data.reason ?? null }, req });
    return NextResponse.json({ donation });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.donation.POST");
  }
}
