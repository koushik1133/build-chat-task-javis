import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId, readJson } from "@/lib/recruiting/http";
import { InterviewPatchSchema, updateInterview } from "@/lib/recruiting/interviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PATCH /api/recruiting/interviews/[id] — confirm a time, complete or cancel. */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await hrScope({ edit: true, bucket: "recruiting" });
  if (!s.ok) return s.res;
  const body = await readJson(req, InterviewPatchSchema);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ interview: await updateInterview(s.scope.dataId, await paramId(ctx), body.data, s.scope.userId) });
  } catch (err) {
    return hrError(err, "recruiting.interview.PATCH");
  }
}
