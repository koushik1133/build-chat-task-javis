import { type NextRequest } from "next/server";
import { withRequestContext } from "@/lib/log/context";
import { learningErrorResponse } from "@/lib/learning/http";
import { learnerSubmit } from "@/lib/learning/learner-http";
import { portalLearner } from "@/lib/learning/portal-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ token: string; enrollment: string }> };

/** POST multipart (lesson_id, body?, file?) — submit an assignment. 10 uploads / minute / IP. */
async function postHandler(req: NextRequest, ctx: Ctx) {
  try {
    const { token, enrollment } = await ctx.params;
    const r = await portalLearner(req, token, "portal:learning-upload", 10);
    if (!r.ok) return r.res;
    return learnerSubmit(req, r.learner, enrollment, "portal.learning.submit");
  } catch (err) {
    return learningErrorResponse(err, "portal.learning.submit");
  }
}

export const POST = withRequestContext(postHandler);
