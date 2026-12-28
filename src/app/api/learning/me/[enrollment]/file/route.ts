import { type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { learningErrorResponse } from "@/lib/learning/http";
import { learnerFile } from "@/lib/learning/learner-http";
import { staffLearner } from "@/lib/learning/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ enrollment: string }> };

/** GET ?lesson=<id> — download a file lesson. */
export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: false });
    const { enrollment } = await ctx.params;
    return learnerFile(req, await staffLearner(scope), enrollment, "learning.me.file");
  } catch (err) {
    return learningErrorResponse(err, "learning.me.file");
  }
}
