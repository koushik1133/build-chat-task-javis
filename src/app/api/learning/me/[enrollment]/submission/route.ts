import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { rateLimitAsync } from "@/lib/request-limits";
import { learningErrorResponse } from "@/lib/learning/http";
import { learnerSubmit } from "@/lib/learning/learner-http";
import { staffLearner } from "@/lib/learning/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ enrollment: string }> };

/** POST multipart (lesson_id, body?, file?) — submit an assignment. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: false });
    if (!(await rateLimitAsync(`learning:submit:${scope.userId}`, 20, 3_600_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const { enrollment } = await ctx.params;
    return learnerSubmit(req, await staffLearner(scope), enrollment, "learning.me.submit");
  } catch (err) {
    return learningErrorResponse(err, "learning.me.submit");
  }
}
