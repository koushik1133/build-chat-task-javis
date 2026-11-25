import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { learningErrorResponse } from "@/lib/learning/http";
import { applyBuilderOp, BuilderOpSchema } from "@/lib/learning/builder";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/learning/courses/[id]/builder — { op: add_section | update_lesson | move_lesson | save_quiz | add_cohort | create_product | … } */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, BuilderOpSchema, 200_000);
    if (!body.ok) return body.res;
    const result = await applyBuilderOp(scope.dataId, id, body.data, scope.userId);
    if (body.data.op !== "move_lesson" && body.data.op !== "move_section") {
      await recordAudit(scope, { action: `course.${body.data.op}`, entity: "course", entityId: id, after: { op: body.data.op, id: result.id ?? null }, req });
    }
    return NextResponse.json(result);
  } catch (err) {
    return learningErrorResponse(err, "learning.builder.POST");
  }
}
