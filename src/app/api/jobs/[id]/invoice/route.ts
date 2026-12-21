import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { paramId } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { billJob } from "@/lib/scheduling/jobs";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/jobs/[id]/invoice — raise the job's invoice (idempotent): the accepted quote's invoice when the job came
 * from one, else labour at the customer rate plus parts. An invoice that was voided is replaced by a new one.
 * 422 `nothing_to_invoice` says why when there is nothing to bill.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const r = await billJob(scope.dataId, id, scope.userId);
    if (!r.invoice) return NextResponse.json({ error: "nothing_to_invoice", detail: r.reason ?? "There is nothing to bill on this job.", notes: r.notes }, { status: 422 });
    void recordAudit(scope, { action: "job.invoiced", entity: "service_job", entityId: id, after: { invoice_id: r.invoice.id, source: r.source }, req });
    return NextResponse.json({ invoice: r.invoice, source: r.source, notes: r.notes }, { status: 201 });
  } catch (err) {
    return schedulingError(err, "jobs.invoice.POST");
  }
}
