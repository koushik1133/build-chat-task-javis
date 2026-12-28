import { type NextRequest } from "next/server";
import { learningErrorResponse } from "@/lib/learning/http";
import { learnerFile } from "@/lib/learning/learner-http";
import { portalLearner } from "@/lib/learning/portal-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string; enrollment: string }> };

/** GET ?lesson=<id> — download a file lesson. */
export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const { token, enrollment } = await ctx.params;
    const r = await portalLearner(req, token, "portal:files");
    if (!r.ok) return r.res;
    return learnerFile(req, r.learner, enrollment, "portal.learning.file");
  } catch (err) {
    return learningErrorResponse(err, "portal.learning.file");
  }
}
