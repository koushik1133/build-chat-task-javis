import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { idParam, spendContext, spendError } from "@/lib/spend/http";
import { batchCsv, getBatch, markBatchPaid } from "@/lib/spend/reimburse";
import { Timestamp } from "@/lib/validation/timestamp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/spend/reimbursements/[id][?format=csv] — batch with its claims, or the payout CSV. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const s = await spendContext(req, { finance: true });
  if (!s.ok) return s.res;
  try {
    const id = await idParam(ctx);
    if (req.nextUrl.searchParams.get("format") === "csv") {
      const csv = await batchCsv(s.ctx.scope.dataId, id);
      if (csv === null) return NextResponse.json({ error: "not_found" }, { status: 404 });
      void recordAudit(s.ctx.scope, { action: "expense_reimbursement.export", entity: "expense_reimbursement", entityId: id, req }).catch(() => undefined);
      return new NextResponse(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="payout-${id.slice(0, 8)}.csv"`, "Cache-Control": "no-store" } });
    }
    const batch = await getBatch(s.ctx.scope.dataId, id);
    return batch ? NextResponse.json({ batch }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return spendError(err, "spend.reimbursement.GET");
  }
}

const Body = z.object({ action: z.literal("mark_paid"), reference: z.string().trim().max(120).nullable().optional(), paid_at: Timestamp.nullable().optional() }).strict();

/** POST /api/spend/reimbursements/[id] — {action: "mark_paid", reference?} → claims paid (claim.paid). */
export async function POST(req: NextRequest, ctx: Ctx) {
  const s = await spendContext(req, { finance: true, write: true });
  if (!s.ok) return s.res;
  const body = await parseBody(req, Body, 4_096);
  if (!body.ok) return body.res;
  try {
    const id = await idParam(ctx);
    const batch = await markBatchPaid(s.ctx.scope.dataId, id, body.data);
    void recordAudit(s.ctx.scope, { action: "expense_reimbursement.paid", entity: "expense_reimbursement", entityId: id, after: { reference: batch.reference, total_minor: batch.total_minor }, req }).catch(() => undefined);
    return NextResponse.json({ batch });
  } catch (err) {
    return spendError(err, "spend.reimbursement.POST");
  }
}
