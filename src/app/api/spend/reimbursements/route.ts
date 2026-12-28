import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { spendContext, spendError } from "@/lib/spend/http";
import { createBatch, listBatches } from "@/lib/spend/reimburse";
import { REIMBURSEMENT_METHODS } from "@/lib/spend/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/spend/reimbursements — payout batches (finance). */
export async function GET(req: NextRequest) {
  const s = await spendContext(req, { finance: true });
  if (!s.ok) return s.res;
  try {
    return NextResponse.json({ batches: await listBatches(s.ctx.scope.dataId) });
  } catch (err) {
    return spendError(err, "spend.reimbursements.GET");
  }
}

const Body = z.object({ claim_ids: z.array(z.string().trim().min(1).max(100)).min(1).max(500), method: z.enum(REIMBURSEMENT_METHODS), reference: z.string().trim().max(120).nullable().optional() }).strict();

/** POST /api/spend/reimbursements — batch approved claims for payout. */
export async function POST(req: NextRequest) {
  const s = await spendContext(req, { finance: true, write: true });
  if (!s.ok) return s.res;
  const body = await parseBody(req, Body, 64_000);
  if (!body.ok) return body.res;
  try {
    const batch = await createBatch(s.ctx.scope.dataId, body.data, s.ctx.scope.userId);
    void recordAudit(s.ctx.scope, { action: "expense_reimbursement.create", entity: "expense_reimbursement", entityId: batch.id, after: { method: batch.method, total_minor: batch.total_minor, claims: batch.claim_count }, req }).catch(() => undefined);
    return NextResponse.json({ batch }, { status: 201 });
  } catch (err) {
    return spendError(err, "spend.reimbursements.POST");
  }
}
