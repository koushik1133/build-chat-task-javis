import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody, paramId } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { PartsSchema, setJobParts } from "@/lib/scheduling/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** PUT /api/jobs/[id]/parts — { parts: [{ product_id, qty }] } (consumed from the van / default location on completion). */
export async function PUT(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, PartsSchema);
    if (!body.ok) return body.res;
    return NextResponse.json({ job: await setJobParts(scope.dataId, await paramId(ctx), body.data.parts, scope.userId) });
  } catch (err) {
    return schedulingError(err, "jobs.parts.PUT");
  }
}
