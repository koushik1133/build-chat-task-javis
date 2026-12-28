import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { decodeCursor } from "@/lib/public-api/pagination";
import { nextCursor, schedulingError } from "@/lib/scheduling/http";
import { JobInputSchema, createJob, listJobs } from "@/lib/scheduling/jobs";
import { isJobStatus } from "@/lib/scheduling/pure";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/jobs?status=&staff_id=&q=&cursor= */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    const sp = req.nextUrl.searchParams;
    const status = sp.get("status");
    const limit = Math.min(Math.max(Number(sp.get("limit")) || 50, 1), 200);
    const rows = await listJobs(scope.dataId, { status: isJobStatus(status) ? status : null, staffId: sp.get("staff_id"), q: sp.get("q"), cursor: decodeCursor(sp.get("cursor")), limit: limit + 1 });
    return NextResponse.json({ jobs: rows.slice(0, limit), next_cursor: nextCursor(rows, limit) });
  } catch (err) {
    return schedulingError(err, "jobs.GET");
  }
}

/** POST /api/jobs — create a job (optionally scheduled + assigned in one go, with conflict check). */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, JobInputSchema);
    if (!body.ok) return body.res;
    const job = await createJob(scope.dataId, body.data, scope.userId);
    void recordAudit(scope, { action: "job.created", entity: "service_job", entityId: job.id, after: { number: job.number, title: job.title }, req });
    return NextResponse.json({ job }, { status: 201 });
  } catch (err) {
    return schedulingError(err, "jobs.POST");
  }
}
