import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope } from "@/lib/recruiting/http";
import { listReviewsForViewer } from "@/lib/people/reviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/people/reviews?cycle_id= — only reviews the caller takes part in (owners/admins: all). */
export async function GET(req: NextRequest) {
  const s = await hrScope({ area: null, edit: false, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    const cycleId = req.nextUrl.searchParams.get("cycle_id")?.slice(0, 100) || null;
    return NextResponse.json({ reviews: await listReviewsForViewer(s.scope.dataId, { userId: s.scope.userId, role: s.scope.role }, { cycle_id: cycleId }) });
  } catch (err) {
    return hrError(err, "people.reviews.GET");
  }
}
