import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { ledgerErrorResponse } from "@/lib/ledger/http";
import { matchLine } from "@/lib/ledger/reconcile";
import { parseBody } from "@/lib/money/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ line_id: z.string().min(1).max(100), entry_id: z.string().min(1).max(100) }).strict();

export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const line = await matchLine(scope.dataId, body.data.line_id, body.data.entry_id, scope.userId);
    void recordAudit(scope, { action: "ledger.bank_matched", entity: "bank_line", entityId: line.id, after: { entry_id: body.data.entry_id }, req });
    return NextResponse.json({ line });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.bank.match");
  }
}
