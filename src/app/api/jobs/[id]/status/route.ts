import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody, paramId } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { StatusSchema, setJobStatus } from "@/lib/scheduling/jobs";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/jobs/[id]/status — { status, note?, skip_invoice?, force? }. Completion consumes parts, logs labour, files the report and raises the invoice. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, StatusSchema);
    if (!body.ok) return body.res;
    if (body.data.status === "invoiced" && !scope.can("billing", true)) return NextResponse.json({ error: "forbidden", detail: "Invoicing needs billing access" }, { status: 403 });
    const id = await paramId(ctx);
    const r = await setJobStatus(scope.dataId, id, body.data.status, { note: body.data.note, actor: scope.userId, skipInvoice: body.data.skip_invoice || !scope.can("billing", true), force: body.data.force });
    void recordAudit(scope, { action: `job.${body.data.status}`, entity: "service_job", entityId: id, req });
    return NextResponse.json({ job: r.job, completion: r.completion ?? null });
  } catch (err) {
    return schedulingError(err, "jobs.status.POST");
  }
}
