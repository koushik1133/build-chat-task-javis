import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { NO_STORE } from "@/lib/fundraising/http";
import { loadPublicCampaign } from "@/lib/fundraising/public";
import { withRequestContext } from "@/lib/log/context";
import { logger } from "@/lib/log/logger";
import { resolveOrgBySlug } from "@/lib/memberships/plans";
import { parseBody } from "@/lib/money/http";
import { finishSetup } from "@/lib/payments/setups";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ org: string; campaign: string }> };
const Body = z.object({ setup: z.string().uuid() }).strict();

/** POST { setup }: the donor is back from saving a card for a regular gift. Answers completed, pending or failed, nothing else. */
async function postHandler(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimitAsync(`give:setup:${clientIp(req)}`, 20, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });
  try {
    const { org: orgSlug, campaign } = await ctx.params;
    const body = await parseBody(req, Body, 512);
    if (!body.ok) return body.res;
    const org = await resolveOrgBySlug(orgSlug);
    const c = org ? await loadPublicCampaign(org.dataId, campaign.toLowerCase()) : null;
    const res = org && c ? await finishSetup(org.dataId, body.data.setup, { purpose: "gift", targetId: null }) : null;
    if (!res) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    return NextResponse.json({ status: res.status, declined: res.error === "card_declined" }, { headers: NO_STORE });
  } catch (err) {
    logger.error("give setup failed", { err: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "internal_error" }, { status: 500, headers: NO_STORE });
  }
}

export const POST = withRequestContext(postHandler);
