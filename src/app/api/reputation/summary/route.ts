import { NextResponse } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { listFeedback } from "@/lib/reputation/campaigns";
import { reputationError } from "@/lib/reputation/errors";
import { reputationSummary } from "@/lib/reputation/reviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/reputation/summary: rating trend, counts and the latest private feedback. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    const [summary, feedback] = await Promise.all([reputationSummary(scope.dataId), listFeedback(scope.dataId, 20)]);
    return NextResponse.json({ summary, feedback, org_slug: scope.orgSlug });
  } catch (err) {
    return reputationError(err, "reputation.summary.GET");
  }
}
