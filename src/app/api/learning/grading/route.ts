import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { learningErrorResponse } from "@/lib/learning/http";
import { gradingQueue } from "@/lib/learning/learner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/learning/grading?status=submitted|passed|needs_revision&course_id= — assignment submissions, oldest first. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: false });
    const sp = new URL(req.url).searchParams;
    const raw = sp.get("status");
    const status = raw === "passed" || raw === "needs_revision" ? raw : "submitted";
    return NextResponse.json({ submissions: await gradingQueue(scope.dataId, { status, courseId: sp.get("course_id")?.slice(0, 100) || null }) });
  } catch (err) {
    return learningErrorResponse(err, "learning.grading.GET");
  }
}
