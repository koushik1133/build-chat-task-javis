import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody, paramId } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { ScheduleSchema, scheduleJob } from "@/lib/scheduling/jobs";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/jobs/[id]/schedule — set time + assignees + vehicle; 409 with conflicts unless `force`. `scheduled_start: null` unschedules. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, ScheduleSchema);
    if (!body.ok) return body.res;
    const id = await paramId(ctx);
    const r = await scheduleJob(scope.dataId, id, body.data, scope.userId);
    void recordAudit(scope, { action: "job.scheduled", entity: "service_job", entityId: id, after: body.data, req });
    return NextResponse.json({ job: r.job, conflicts: r.conflicts, resource_conflicts: r.resourceConflicts });
  } catch (err) {
    return schedulingError(err, "jobs.schedule.POST");
  }
}
