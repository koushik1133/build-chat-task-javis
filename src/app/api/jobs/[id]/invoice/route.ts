import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { paramId } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { generateJobInvoice } from "@/lib/scheduling/jobs";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/jobs/[id]/invoice — raise the labour + parts invoice for a completed job (idempotent). */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const invoice = await generateJobInvoice(scope.dataId, id, scope.userId);
    if (!invoice) return NextResponse.json({ error: "nothing_to_invoice", detail: "No labour rate or parts to bill" }, { status: 422 });
    void recordAudit(scope, { action: "job.invoiced", entity: "service_job", entityId: id, after: { invoice_id: invoice.id }, req });
    return NextResponse.json({ invoice }, { status: 201 });
  } catch (err) {
    return schedulingError(err, "jobs.invoice.POST");
  }
}
