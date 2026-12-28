import { NextResponse, type NextRequest } from "next/server";
import { clientIp, rateLimitAsync, readCappedText } from "@/lib/request-limits";
import { withRequestContext } from "@/lib/log/context";
import { logger } from "@/lib/log/logger";
import { resolveOrgBySlug } from "@/lib/memberships/plans";
import { FundError, NO_STORE } from "@/lib/fundraising/http";
import { DonateSchema, donate, loadPublicCampaign } from "@/lib/fundraising/public";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ org: string; campaign: string }> };

/**
 * POST /api/give/[org]/[campaign]/donate — public gift (one-off or monthly/yearly). The response never
 * reveals whether the email already belonged to a contact. Repeating a submit with the same
 * `idempotency_key` returns the first outcome and never charges twice.
 */
async function postHandler(req: NextRequest, ctx: Ctx) {
  const ip = clientIp(req);
  if (!(await rateLimitAsync(`give:donate:${ip}`, 10, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });
  try {
    const { org: orgSlug, campaign: slug } = await ctx.params;
    const text = await readCappedText(req, 16_384);
    if (text === null) return NextResponse.json({ error: "payload_too_large" }, { status: 413, headers: NO_STORE });
    let json: unknown;
    try {
      json = JSON.parse(text || "{}");
    } catch {
      return NextResponse.json({ error: "invalid_json" }, { status: 400, headers: NO_STORE });
    }
    const parsed = DonateSchema.safeParse(json);
    if (!parsed.success) return NextResponse.json({ error: "invalid_body", detail: parsed.error.flatten() }, { status: 400, headers: NO_STORE });
    if (!(await rateLimitAsync(`give:email:${parsed.data.donor.email}`, 10, 3_600_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });
    const org = await resolveOrgBySlug(orgSlug);
    if (!org) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const c = await loadPublicCampaign(org.dataId, slug.toLowerCase());
    if (!c) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const out = await donate(org.dataId, orgSlug.toLowerCase(), c, parsed.data, { ip, ua: req.headers.get("user-agent") });
    return NextResponse.json(out, { status: out.status === "succeeded" ? 201 : out.status === "redirect" ? 200 : 402, headers: NO_STORE });
  } catch (err) {
    if (err instanceof FundError) return NextResponse.json({ error: err.code, detail: err.message }, { status: err.status, headers: NO_STORE });
    logger.error("give donate failed", { err: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "internal_error" }, { status: 500, headers: NO_STORE });
  }
}

export const POST = withRequestContext(postHandler);
