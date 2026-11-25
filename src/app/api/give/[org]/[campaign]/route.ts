import { NextResponse, type NextRequest } from "next/server";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import { withRequestContext } from "@/lib/log/context";
import { getBranding } from "@/lib/branding";
import { logger } from "@/lib/log/logger";
import { resolveOrgBySlug } from "@/lib/memberships/plans";
import { NO_STORE } from "@/lib/fundraising/http";
import { loadPublicCampaign, publicCampaign } from "@/lib/fundraising/public";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ org: string; campaign: string }> };

/** GET /api/give/[org]/[campaign] — campaign detail for the donate page (progress, amounts, funds, leaderboard). */
async function getHandler(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimitAsync(`give:get:${clientIp(req)}`, 120, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });
  try {
    const { org: orgSlug, campaign: slug } = await ctx.params;
    const org = await resolveOrgBySlug(orgSlug);
    if (!org) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const c = await loadPublicCampaign(org.dataId, slug.toLowerCase());
    if (!c) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const [campaign, branding] = await Promise.all([publicCampaign(org.dataId, c), getBranding(org.dataId).catch(() => null)]);
    return NextResponse.json({ org: { name: branding?.brand_name ?? org.name }, campaign }, { headers: NO_STORE });
  } catch (err) {
    logger.error("give campaign failed", { err: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "internal_error" }, { status: 500, headers: NO_STORE });
  }
}

export const GET = withRequestContext(getHandler);
