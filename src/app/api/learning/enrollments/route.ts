import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { learningErrorResponse } from "@/lib/learning/http";
import { enroll, listEnrollments, ManualEnrollSchema } from "@/lib/learning/enrollments";
import { ENROLLMENT_STATUSES, pick } from "@/lib/learning/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/learning/enrollments?course_id=&status=&contact_id=&staff_id=&limit= */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: false });
    const sp = new URL(req.url).searchParams;
    const s = sp.get("status");
    const enrollments = await listEnrollments(scope.dataId, {
      courseId: sp.get("course_id")?.slice(0, 100) || null,
      contactId: sp.get("contact_id")?.slice(0, 100) || null,
      staffId: sp.get("staff_id")?.slice(0, 100) || null,
      status: s ? pick(ENROLLMENT_STATUSES, s, "active") : null,
      limit: Math.min(Number(sp.get("limit")) || 100, 500),
    });
    return NextResponse.json({ enrollments });
  } catch (err) {
    return learningErrorResponse(err, "learning.enrollments.GET");
  }
}

/** POST — manual enrolment of a contact or staff member (idempotent: 200 with created=false when already enrolled). */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: true });
    const body = await parseBody(req, ManualEnrollSchema);
    if (!body.ok) return body.res;
    const r = await enroll(scope.dataId, { courseId: body.data.course_id, contactId: body.data.contact_id ?? null, staffId: body.data.staff_id ?? null, cohortId: body.data.cohort_id ?? null, source: "manual", sourceRef: scope.userId, notify: body.data.notify });
    if (r.created || r.reactivated) await recordAudit(scope, { action: "course.enroll", entity: "course_enrollment", entityId: r.enrollment.id, after: { course_id: body.data.course_id, contact_id: body.data.contact_id ?? null, staff_id: body.data.staff_id ?? null }, req });
    return NextResponse.json(r, { status: r.created ? 201 : 200 });
  } catch (err) {
    return learningErrorResponse(err, "learning.enrollments.POST");
  }
}
