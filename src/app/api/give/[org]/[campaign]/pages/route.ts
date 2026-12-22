import { NextResponse, type NextRequest } from "next/server";
import { clientIp, rateLimitAsync, readCappedText } from "@/lib/request-limits";
import { withRequestContext } from "@/lib/log/context";
import { logger } from "@/lib/log/logger";
import { resolveOrgBySlug } from "@/lib/memberships/plans";
import { FundError, NO_STORE } from "@/lib/fundraising/http";
import { CreatePageSchema, createPeerPage } from "@/lib/fundraising/pages";
import { loadPublicCampaign } from "@/lib/fundraising/public";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ org: string; campaign: string }> };

/**
 * POST /api/give/[org]/[campaign]/pages — a supporter starts their own fundraising page. The page stays
 * pending until the owner opens the emailed link; the response never includes that link.
 */
async function postHandler(req: NextRequest, ctx: Ctx) {
  const ip = clientIp(req);
  if (!(await rateLimitAsync(`give:page:${ip}`, 5, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });
  try {
    const { org: orgSlug, campaign: slug } = await ctx.params;
    const text = await readCappedText(req, 12_000);
    if (text === null) return NextResponse.json({ error: "payload_too_large" }, { status: 413, headers: NO_STORE });
    let json: unknown;
    try {
      json = JSON.parse(text || "{}");
    } catch {
      return NextResponse.json({ error: "invalid_json" }, { status: 400, headers: NO_STORE });
    }
    const parsed = CreatePageSchema.safeParse(json);
    if (!parsed.success) return NextResponse.json({ error: "invalid_body", detail: parsed.error.flatten() }, { status: 400, headers: NO_STORE });
    if (!(await rateLimitAsync(`give:page:email:${parsed.data.owner.email}`, 5, 3_600_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });
    const org = await resolveOrgBySlug(orgSlug);
    if (!org) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const c = await loadPublicCampaign(org.dataId, slug.toLowerCase());
    if (!c || c.status !== "active") return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const { slug: pageSlug } = await createPeerPage(org.dataId, c, orgSlug.toLowerCase(), parsed.data);
    return NextResponse.json({ status: "pending", slug: pageSlug }, { status: 202, headers: NO_STORE });
  } catch (err) {
    if (err instanceof FundError) return NextResponse.json({ error: err.code, detail: err.message }, { status: err.status, headers: NO_STORE });
    logger.error("give page create failed", { err: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "internal_error" }, { status: 500, headers: NO_STORE });
  }
}

export const POST = withRequestContext(postHandler);
