import { NextResponse, type NextRequest } from "next/server";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import { withRequestContext } from "@/lib/log/context";
import { getBranding } from "@/lib/branding";
import { logger } from "@/lib/log/logger";
import { resolveOrgBySlug } from "@/lib/memberships/plans";
import { NO_STORE } from "@/lib/fundraising/http";
import { publicCampaigns } from "@/lib/fundraising/public";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/give/[org] — public list of an organisation's campaigns (drafts and paused ones are hidden). */
async function getHandler(req: NextRequest, ctx: { params: Promise<{ org: string }> }) {
  if (!(await rateLimitAsync(`give:list:${clientIp(req)}`, 120, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });
  try {
    const { org: slug } = await ctx.params;
    const org = await resolveOrgBySlug(slug);
    if (!org) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const [campaigns, branding] = await Promise.all([publicCampaigns(org.dataId), getBranding(org.dataId).catch(() => null)]);
    return NextResponse.json({ org: { name: branding?.brand_name ?? org.name }, campaigns }, { headers: NO_STORE });
  } catch (err) {
    logger.error("give list failed", { err: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "internal_error" }, { status: 500, headers: NO_STORE });
  }
}

export const GET = withRequestContext(getHandler);
