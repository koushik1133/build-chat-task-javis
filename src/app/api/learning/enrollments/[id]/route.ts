import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { learningErrorResponse } from "@/lib/learning/http";
import { EnrollmentPatchSchema, getEnrollment, updateEnrollment } from "@/lib/learning/enrollments";
import { learnerOutline } from "@/lib/learning/learner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET — enrolment with the learner's outline (per-lesson completion and lock state). */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: false });
    const { id } = await ctx.params;
    const enrollment = await getEnrollment(scope.dataId, id);
    if (!enrollment) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const learner = enrollment.contact_id ? { dataId: scope.dataId, contactId: enrollment.contact_id } : { dataId: scope.dataId, staffId: enrollment.staff_id ?? "" };
    const outline = await learnerOutline(learner, id);
    return NextResponse.json({ enrollment, outline });
  } catch (err) {
    return learningErrorResponse(err, "learning.enrollment.GET");
  }
}

/** PATCH — revoke / restore access, move cohort, revoke the certificate. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, EnrollmentPatchSchema);
    if (!body.ok) return body.res;
    const enrollment = await updateEnrollment(scope.dataId, id, body.data);
    await recordAudit(scope, { action: "course_enrollment.update", entity: "course_enrollment", entityId: id, after: body.data as Record<string, unknown>, req });
    return NextResponse.json({ enrollment });
  } catch (err) {
    return learningErrorResponse(err, "learning.enrollment.PATCH");
  }
}
