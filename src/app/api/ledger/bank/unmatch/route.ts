import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { ledgerErrorResponse } from "@/lib/ledger/http";
import { unmatchLine } from "@/lib/ledger/reconcile";
import { parseBody } from "@/lib/money/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ line_id: z.string().min(1).max(100) }).strict();

/** POST { line_id } — undo a match (reverses the settlement transfer / categorisation entry). Reconciled lines are locked. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const line = await unmatchLine(scope.dataId, body.data.line_id, scope.userId);
    void recordAudit(scope, { action: "ledger.bank_unmatched", entity: "bank_line", entityId: line.id, req });
    return NextResponse.json({ line });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.bank.unmatch");
  }
}
