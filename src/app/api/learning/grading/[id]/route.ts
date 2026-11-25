import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { learningErrorResponse } from "@/lib/learning/http";
import { GradeSchema, gradeSubmission } from "@/lib/learning/learner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** POST — grade one submission: { status: passed | needs_revision, grade_pct?, feedback? }. Passing completes the lesson. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, GradeSchema);
    if (!body.ok) return body.res;
    const result = await gradeSubmission(scope.dataId, id, body.data, { userId: scope.userId, email: scope.email });
    await recordAudit(scope, { action: "assignment.grade", entity: "assignment_submission", entityId: id, after: { status: body.data.status, grade_pct: body.data.grade_pct ?? null }, req });
    return NextResponse.json(result);
  } catch (err) {
    return learningErrorResponse(err, "learning.grade.POST");
  }
}
