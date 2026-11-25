import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { clientIp, rateLimitAsync, readCappedText } from "@/lib/request-limits";
import { withRequestContext } from "@/lib/log/context";
import { logger } from "@/lib/log/logger";
import { resolveOrgBySlug } from "@/lib/memberships/plans";
import { FundError, NO_STORE } from "@/lib/fundraising/http";
import { getPageBySlug, toPublicPage, verifyPeerPage } from "@/lib/fundraising/pages";
import { loadPublicCampaign } from "@/lib/fundraising/public";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ org: string; campaign: string; page: string }> };
const notFound = () => NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });

async function resolve(ctx: Ctx) {
  const { org: orgSlug, campaign: slug, page } = await ctx.params;
  const org = await resolveOrgBySlug(orgSlug);
  if (!org) return null;
  const c = await loadPublicCampaign(org.dataId, slug.toLowerCase());
  if (!c || !c.allow_peer_pages) return null;
  return { org, c, page: page.toLowerCase() };
}

/** GET /api/give/[org]/[campaign]/pages/[page] — a live supporter page (pending and hidden pages 404). */
async function getHandler(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimitAsync(`give:pageget:${clientIp(req)}`, 120, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });
  try {
    const r = await resolve(ctx);
    if (!r) return notFound();
    const p = await getPageBySlug(r.org.dataId, r.c.id, r.page, r.c.currency);
    if (!p || p.status !== "active") return notFound();
    return NextResponse.json({ page: toPublicPage(p), campaign: { slug: r.c.slug, title: r.c.title, currency: r.c.currency } }, { headers: NO_STORE });
  } catch (err) {
    logger.error("give page get failed", { err: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "internal_error" }, { status: 500, headers: NO_STORE });
  }
}

const Verify = z.object({ token: z.string().min(10).max(100) }).strict();

/** POST /api/give/[org]/[campaign]/pages/[page] { token } — the owner confirms their page from the emailed link. */
async function postHandler(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimitAsync(`give:pageverify:${clientIp(req)}`, 10, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });
  try {
    const text = await readCappedText(req, 1_024);
    if (text === null) return NextResponse.json({ error: "payload_too_large" }, { status: 413, headers: NO_STORE });
    let json: unknown;
    try {
      json = JSON.parse(text || "{}");
    } catch {
      return NextResponse.json({ error: "invalid_json" }, { status: 400, headers: NO_STORE });
    }
    const parsed = Verify.safeParse(json);
    if (!parsed.success) return NextResponse.json({ error: "invalid_body" }, { status: 400, headers: NO_STORE });
    const r = await resolve(ctx);
    if (!r) return notFound();
    const p = await verifyPeerPage(r.org.dataId, r.c.id, r.page, parsed.data.token);
    return NextResponse.json({ page: toPublicPage(p) }, { headers: NO_STORE });
  } catch (err) {
    if (err instanceof FundError) return NextResponse.json({ error: err.code, detail: err.message }, { status: err.status, headers: NO_STORE });
    logger.error("give page verify failed", { err: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "internal_error" }, { status: 500, headers: NO_STORE });
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
