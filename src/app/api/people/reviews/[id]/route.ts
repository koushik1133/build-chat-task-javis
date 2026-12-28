import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId, readJson } from "@/lib/recruiting/http";
import { getReviewForViewer, ReviewSubmitSchema, saveReview } from "@/lib/people/reviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET — a review the caller may read; anything else is a 404. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ area: null, edit: false, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    return NextResponse.json({ review: await getReviewForViewer(s.scope.dataId, await paramId(ctx), { userId: s.scope.userId, role: s.scope.role }) });
  } catch (err) {
    return hrError(err, "people.review.GET");
  }
}

/** PATCH — the assigned reviewer saves a draft or submits ({ submit: true } locks it). */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ area: null, edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  const body = await readJson(req, ReviewSubmitSchema);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ review: await saveReview(s.scope.dataId, await paramId(ctx), { userId: s.scope.userId, role: s.scope.role }, body.data) });
  } catch (err) {
    return hrError(err, "people.review.PATCH");
  }
}
