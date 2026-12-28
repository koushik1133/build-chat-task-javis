import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { learningErrorResponse, NO_STORE } from "@/lib/learning/http";
import { joinInternalCourse, myTraining } from "@/lib/learning/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/learning/me — the caller's internal training (as their workforce staff profile). */
export async function GET() {
  try {
    const scope = await requireScope({ area: "knowledge", edit: false });
    return NextResponse.json(await myTraining(scope), { headers: NO_STORE });
  } catch (err) {
    return learningErrorResponse(err, "learning.me.GET");
  }
}

const Join = z.object({ course_id: z.string().min(1).max(100) }).strict();

/** POST { course_id } — join a published internal course. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: false });
    const body = await parseBody(req, Join);
    if (!body.ok) return body.res;
    return NextResponse.json({ enrollment: await joinInternalCourse(scope, body.data.course_id) }, { status: 201 });
  } catch (err) {
    return learningErrorResponse(err, "learning.me.POST");
  }
}
