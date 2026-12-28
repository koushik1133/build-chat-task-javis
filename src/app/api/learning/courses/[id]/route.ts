import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { learningErrorResponse } from "@/lib/learning/http";
import { CoursePatchSchema, courseSections, mustGetCourse, publishProblems, updateCourse } from "@/lib/learning/courses";
import { cohortsFor } from "@/lib/learning/builder";
import { quizzesForCourse } from "@/lib/learning/quizzes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET — the full builder view: course, sections + lessons, quizzes (with answers), cohorts, publish checklist. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: false });
    const { id } = await ctx.params;
    const course = await mustGetCourse(scope.dataId, id);
    const [sections, quizzes, cohorts, problems] = await Promise.all([courseSections(scope.dataId, id), quizzesForCourse(scope.dataId, id), cohortsFor(scope.dataId, id), publishProblems(scope.dataId, id)]);
    // Answers are for course editors: a view-only member may be a learner on this very course.
    const shown = scope.can("knowledge", true) ? quizzes : quizzes.map((z) => ({ ...z, questions: z.questions.map((q) => ({ ...q, correct: [], explanation: null })) }));
    return NextResponse.json({ course, sections, quizzes: shown, cohorts, publish_problems: problems, org_slug: scope.orgSlug });
  } catch (err) {
    return learningErrorResponse(err, "learning.course.GET");
  }
}

/** PATCH — settings, pricing link, gating plans, status (publishing is validated). */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, CoursePatchSchema, 100_000);
    if (!body.ok) return body.res;
    const course = await updateCourse(scope.dataId, id, body.data);
    await recordAudit(scope, { action: body.data.status ? `course.${body.data.status}` : "course.update", entity: "course", entityId: id, after: body.data as Record<string, unknown>, req });
    return NextResponse.json({ course });
  } catch (err) {
    return learningErrorResponse(err, "learning.course.PATCH");
  }
}

/** DELETE archives the course: learners keep progress and certificates; it leaves the catalog. */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: true });
    const { id } = await ctx.params;
    const course = await updateCourse(scope.dataId, id, { status: "archived" });
    await recordAudit(scope, { action: "course.archive", entity: "course", entityId: id, req });
    return NextResponse.json({ course });
  } catch (err) {
    return learningErrorResponse(err, "learning.course.DELETE");
  }
}
