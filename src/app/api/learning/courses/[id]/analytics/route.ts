import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { learningErrorResponse } from "@/lib/learning/http";
import { courseAnalytics } from "@/lib/learning/analytics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET — completion funnel, quiz pass rates, drop-off lessons, per-lesson completions. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: false });
    const { id } = await ctx.params;
    return NextResponse.json({ analytics: await courseAnalytics(scope.dataId, id) });
  } catch (err) {
    return learningErrorResponse(err, "learning.analytics.GET");
  }
}
