import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { parseBody } from "@/lib/money/http";
import { withRequestContext } from "@/lib/log/context";
import { learningErrorResponse, NO_STORE } from "@/lib/learning/http";
import { portalLearner } from "@/lib/learning/portal-http";
import { portalJoinViaMembership, portalLearning } from "@/lib/learning/public";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };

/** GET /api/p/portal/[token]/learning — the contact's courses + courses their membership unlocks. */
async function getHandler(req: NextRequest, ctx: Ctx) {
  try {
    const { token } = await ctx.params;
    const r = await portalLearner(req, token);
    if (!r.ok) return r.res;
    return NextResponse.json(await portalLearning(r.learner.dataId, r.learner.contactId), { headers: NO_STORE });
  } catch (err) {
    return learningErrorResponse(err, "portal.learning.GET");
  }
}

const Join = z.object({ course_id: z.string().min(1).max(100) }).strict();

/** POST { course_id } — join a course included in the contact's membership. */
async function postHandler(req: NextRequest, ctx: Ctx) {
  try {
    const { token } = await ctx.params;
    const r = await portalLearner(req, token);
    if (!r.ok) return r.res;
    const body = await parseBody(req, Join, 4_096);
    if (!body.ok) return body.res;
    return NextResponse.json({ enrollment: await portalJoinViaMembership(r.learner.dataId, r.learner.contactId, body.data.course_id) }, { status: 201, headers: NO_STORE });
  } catch (err) {
    return learningErrorResponse(err, "portal.learning.POST");
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
