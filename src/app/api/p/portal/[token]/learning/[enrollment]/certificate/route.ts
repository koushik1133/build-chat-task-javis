import { type NextRequest } from "next/server";
import { learningErrorResponse } from "@/lib/learning/http";
import { learnerCertificate } from "@/lib/learning/learner-http";
import { portalLearner } from "@/lib/learning/portal-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string; enrollment: string }> };

/** GET — the learner's certificate PDF. */
export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const { token, enrollment } = await ctx.params;
    const r = await portalLearner(req, token);
    if (!r.ok) return r.res;
    return learnerCertificate(r.learner, enrollment, "portal.learning.certificate");
  } catch (err) {
    return learningErrorResponse(err, "portal.learning.certificate");
  }
}
