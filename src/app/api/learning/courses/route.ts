import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { learningErrorResponse } from "@/lib/learning/http";
import { CourseInputSchema, createCourse, listCourses } from "@/lib/learning/courses";
import { learningOverview } from "@/lib/learning/analytics";
import { COURSE_STATUSES, pick } from "@/lib/learning/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/learning/courses?status=&q= — courses with lesson / learner counts, plus the overview tiles. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: false });
    const sp = new URL(req.url).searchParams;
    const rawStatus = sp.get("status");
    const [courses, overview] = await Promise.all([
      listCourses(scope.dataId, { status: rawStatus ? pick(COURSE_STATUSES, rawStatus, "draft") : null, q: sp.get("q")?.slice(0, 100) ?? null }),
      learningOverview(scope.dataId),
    ]);
    return NextResponse.json({ courses, overview, org_slug: scope.orgSlug });
  } catch (err) {
    return learningErrorResponse(err, "learning.courses.GET");
  }
}

/** POST /api/learning/courses — create a draft course (optionally from an outline). */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: true });
    const body = await parseBody(req, CourseInputSchema, 200_000);
    if (!body.ok) return body.res;
    const course = await createCourse(scope.dataId, body.data, scope.userId);
    await recordAudit(scope, { action: "course.create", entity: "course", entityId: course.id, after: { title: course.title, slug: course.slug }, req });
    return NextResponse.json({ course }, { status: 201 });
  } catch (err) {
    return learningErrorResponse(err, "learning.courses.POST");
  }
}
