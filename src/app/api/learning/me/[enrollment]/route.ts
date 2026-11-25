import { type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { learningErrorResponse } from "@/lib/learning/http";
import { learnerGet, learnerPost } from "@/lib/learning/learner-http";
import { staffLearner } from "@/lib/learning/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ enrollment: string }> };

/** GET — outline, or `?lesson=<id>` for one lesson's content. */
export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: false });
    const { enrollment } = await ctx.params;
    return learnerGet(req, await staffLearner(scope), enrollment, "learning.me.lesson.GET");
  } catch (err) {
    return learningErrorResponse(err, "learning.me.lesson.GET");
  }
}

/** POST { action: complete | submit_quiz, lesson_id, answers? } */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: false });
    const { enrollment } = await ctx.params;
    return learnerPost(req, await staffLearner(scope), enrollment, "learning.me.lesson.POST");
  } catch (err) {
    return learningErrorResponse(err, "learning.me.lesson.POST");
  }
}
