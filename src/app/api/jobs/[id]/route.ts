import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody, paramId } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { JobPatchSchema, getJob, listJobEvents, updateJob } from "@/lib/scheduling/jobs";
import { listAttachments } from "@/lib/attachments/store";
import { queryOne } from "@/lib/dsql";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/jobs/[id] — job + timeline + photos + the customer's contact details. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    const job = await getJob(scope.dataId, await paramId(ctx));
    if (!job) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const [events, photos] = await Promise.all([listJobEvents(scope.dataId, job.id), listAttachments(scope.dataId, "service_job", job.id)]);
    const contact = job.contact_id ? await queryOne<{ id: string; full_name: string; email: string | null; phone: string | null }>(`SELECT id, full_name, email, phone FROM crm_contacts WHERE user_id = $1 AND id = $2`, [scope.dataId, job.contact_id]).catch(() => null) : null;
    return NextResponse.json({ job, events, photos, contact });
  } catch (err) {
    return schedulingError(err, "jobs.id.GET");
  }
}

/** PATCH /api/jobs/[id] — edit details (title, address, coordinates, priority, links, checklist, labour minutes). */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, JobPatchSchema);
    if (!body.ok) return body.res;
    const id = await paramId(ctx);
    const job = await updateJob(scope.dataId, id, body.data, scope.userId);
    void recordAudit(scope, { action: "job.updated", entity: "service_job", entityId: id, after: body.data, req });
    return NextResponse.json({ job });
  } catch (err) {
    return schedulingError(err, "jobs.id.PATCH");
  }
}
