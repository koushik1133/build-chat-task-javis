import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { ledgerErrorResponse } from "@/lib/ledger/http";
import { postPayroll } from "@/lib/ledger/posting";
import { parseBody } from "@/lib/money/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict();

/** POST { from, to } — accrue gross pay from the payroll export (idempotent per range). */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const result = await postPayroll(scope.dataId, body.data);
    void recordAudit(scope, { action: "ledger.payroll_posted", entity: "ledger_payroll", entityId: `${body.data.from}:${body.data.to}`, after: { ...result }, req });
    return NextResponse.json({ result });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.payroll.POST");
  }
}
