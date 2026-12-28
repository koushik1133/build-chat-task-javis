import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId, readJson } from "@/lib/recruiting/http";
import { createInterview, InterviewCreateSchema } from "@/lib/recruiting/interviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/recruiting/applications/[id]/interviews — self-schedule link, proposed slots or a fixed time; emails the candidate. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await hrScope({ edit: true, bucket: "recruiting" });
  if (!s.ok) return s.res;
  const body = await readJson(req, InterviewCreateSchema);
  if (!body.ok) return body.res;
  try {
    const out = await createInterview(s.scope.dataId, await paramId(ctx), body.data, s.scope.userId);
    return NextResponse.json(out, { status: 201 });
  } catch (err) {
    return hrError(err, "recruiting.interviews.POST");
  }
}
