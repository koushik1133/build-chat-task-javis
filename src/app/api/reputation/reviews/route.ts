import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { reputationError } from "@/lib/reputation/errors";
import { REVIEW_STATES } from "@/lib/reputation/pure";
import { ManualReviewSchema, addManualReview, listReviews } from "@/lib/reputation/reviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Q = z.object({ state: z.enum(REVIEW_STATES).optional(), rating: z.coerce.number().int().min(1).max(5).optional(), source: z.string().max(100).optional(), unreplied: z.enum(["1"]).optional(), q: z.string().max(100).optional() });

/** GET /api/reputation/reviews?state=&rating=&source=&unreplied=1&q= */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    const p = Q.safeParse(Object.fromEntries(req.nextUrl.searchParams));
    if (!p.success) return NextResponse.json({ error: "invalid_query" }, { status: 400 });
    return NextResponse.json({ reviews: await listReviews(scope.dataId, { state: p.data.state, rating: p.data.rating, sourceId: p.data.source, unreplied: p.data.unreplied === "1", q: p.data.q, limit: 100 }) });
  } catch (err) {
    return reputationError(err, "reputation.reviews.GET");
  }
}

/** POST: add a review by hand. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const body = await parseBody(req, ManualReviewSchema);
    if (!body.ok) return body.res;
    const review = await addManualReview(scope.dataId, body.data);
    await recordAudit(scope, { action: "review.add", entity: "review", entityId: review.id, after: { rating: review.rating, author: review.author_name }, req });
    return NextResponse.json({ review }, { status: 201 });
  } catch (err) {
    return reputationError(err, "reputation.reviews.POST");
  }
}
