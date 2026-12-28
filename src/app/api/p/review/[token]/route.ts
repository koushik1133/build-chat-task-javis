import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { paramToken, parseBody, publicRateLimit } from "@/lib/money/http";
import { publicReviewPage, recordClick, submitFeedback } from "@/lib/reputation/campaigns";
import { ReputationError } from "@/lib/reputation/errors";
import { resolveShareToken } from "@/lib/share-tokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const limited = await publicRateLimit(req, "review");
  if (limited) return limited;
  try {
    const share = await resolveShareToken("review", await paramToken(ctx));
    const page = share ? await publicReviewPage(share.user_id, share.entity_id) : null;
    if (!page) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ page }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[p.review.GET]", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("click") }).strict(),
  z.object({ action: z.literal("feedback"), message: z.string().trim().min(1).max(4000) }).strict(),
]);

/** POST { action: click | feedback }. Private feedback is optional and never replaces the public link. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const limited = await publicRateLimit(req, "review-act", 15);
  if (limited) return limited;
  try {
    const share = await resolveShareToken("review", await paramToken(ctx));
    if (!share) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const body = await parseBody(req, Body, 8_192);
    if (!body.ok) return body.res;
    if (body.data.action === "click") await recordClick(share.user_id, share.entity_id);
    else await submitFeedback(share.user_id, share.entity_id, body.data.message);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof ReputationError) return NextResponse.json({ error: err.code }, { status: err.status });
    console.error("[p.review.POST]", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
