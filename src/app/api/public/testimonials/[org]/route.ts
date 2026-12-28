import { NextRequest, NextResponse } from "next/server";
import { queryOne } from "@/lib/dsql";
import { publicWall } from "@/lib/reputation/reviews";
import { publicTestimonials } from "@/lib/engagement/reviews";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/public/testimonials/[org] -> published testimonials for embedding (CORS-open, cacheable). */
export async function GET(req: NextRequest, ctx: { params: Promise<{ org: string }> }) {
  if (!(await rateLimitAsync(`testimonials:${clientIp(req)}`, 120, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  try {
    const { org } = await ctx.params;
    const data = await publicTestimonials(org);
    if (!data) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const owner = await queryOne<{ owner_user_id: string }>(`SELECT owner_user_id FROM organizations WHERE lower(slug) = lower($1) LIMIT 1`, [org]);
    const reviews = owner ? await publicWall(owner.owner_user_id).catch(() => null) : null;
    return NextResponse.json({ ...data, reviews }, { headers: { "Cache-Control": "public, max-age=300, s-maxage=300", "Access-Control-Allow-Origin": "*" } });
  } catch (err) {
    console.error("[testimonials] GET failed:", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
