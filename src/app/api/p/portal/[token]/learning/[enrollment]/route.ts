import { type NextRequest } from "next/server";
import { withRequestContext } from "@/lib/log/context";
import { learningErrorResponse } from "@/lib/learning/http";
import { learnerGet, learnerPost } from "@/lib/learning/learner-http";
import { portalLearner } from "@/lib/learning/portal-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string; enrollment: string }> };

/** GET — course outline for the learner, or `?lesson=<id>` for one lesson (drip + access enforced). */
async function getHandler(req: NextRequest, ctx: Ctx) {
  try {
    const { token, enrollment } = await ctx.params;
    const r = await portalLearner(req, token);
    if (!r.ok) return r.res;
    return learnerGet(req, r.learner, enrollment, "portal.learning.lesson.GET");
  } catch (err) {
    return learningErrorResponse(err, "portal.learning.lesson.GET");
  }
}

/** POST { action: complete | submit_quiz, lesson_id, answers? } */
async function postHandler(req: NextRequest, ctx: Ctx) {
  try {
    const { token, enrollment } = await ctx.params;
    const r = await portalLearner(req, token);
    if (!r.ok) return r.res;
    return learnerPost(req, r.learner, enrollment, "portal.learning.lesson.POST");
  } catch (err) {
    return learningErrorResponse(err, "portal.learning.lesson.POST");
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
