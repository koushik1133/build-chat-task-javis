import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody, paramId } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { ChecklistPatchSchema, updateChecklistItem } from "@/lib/scheduling/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** PATCH /api/jobs/[id]/checklist — { item_id, done?, notes?, photo_ids? } */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, ChecklistPatchSchema);
    if (!body.ok) return body.res;
    return NextResponse.json({ job: await updateChecklistItem(scope.dataId, await paramId(ctx), body.data, scope.userId) });
  } catch (err) {
    return schedulingError(err, "jobs.checklist.PATCH");
  }
}
