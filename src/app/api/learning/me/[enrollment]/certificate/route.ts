import { type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { learningErrorResponse } from "@/lib/learning/http";
import { learnerCertificate } from "@/lib/learning/learner-http";
import { staffLearner } from "@/lib/learning/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ enrollment: string }> };

/** GET — my certificate PDF. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: false });
    const { enrollment } = await ctx.params;
    return learnerCertificate(await staffLearner(scope), enrollment, "learning.me.certificate");
  } catch (err) {
    return learningErrorResponse(err, "learning.me.certificate");
  }
}
