import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { paramId } from "@/lib/money/http";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { getDonor } from "@/lib/fundraising/donors";
import { listPledges } from "@/lib/fundraising/pledges";
import { listRecurringGifts } from "@/lib/fundraising/recurring";
import { listDonations } from "@/lib/fundraising/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/fundraising/donors/[contactId] — rollup, recent gifts, regular gifts and pledges. */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const id = await paramId(ctx);
    const donor = await getDonor(scope.dataId, id);
    if (!donor) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const [donations, recurring, pledges] = await Promise.all([
      listDonations(scope.dataId, { contactId: id, limit: 50 }),
      listRecurringGifts(scope.dataId, { contactId: id, limit: 20 }),
      listPledges(scope.dataId, { contactId: id, limit: 20 }),
    ]);
    return NextResponse.json({ donor, donations, recurring, pledges });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.donor.GET");
  }
}
