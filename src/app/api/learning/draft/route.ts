import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { rateLimitAsync } from "@/lib/request-limits";
import { learningErrorResponse } from "@/lib/learning/http";
import { DraftInputSchema, draftCourseOutline } from "@/lib/learning/draft";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** POST /api/learning/draft — AI course outline (metered). Returns the draft only; nothing is saved. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: true });
    if (!(await rateLimitAsync(`learning:draft:${scope.userId}`, 10, 3_600_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const body = await parseBody(req, DraftInputSchema);
    if (!body.ok) return body.res;
    return NextResponse.json({ outline: await draftCourseOutline(scope.dataId, body.data) });
  } catch (err) {
    return learningErrorResponse(err, "learning.draft.POST");
  }
}
