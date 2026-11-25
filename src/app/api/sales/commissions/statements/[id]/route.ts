import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { getStatement, markStatementPaid } from "@/lib/sales/commissions";
import { idParam, salesError, salesScope } from "@/lib/sales/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  const s = await salesScope(false);
  if (!s.ok) return s.res;
  try {
    const statement = await getStatement(s.scope.dataId, await idParam(ctx));
    if (statement.member_user_id !== s.scope.userId && !s.scope.can("billing", true)) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ statement });
  } catch (err) {
    return salesError(err, "sales.statement.GET");
  }
}

const Paid = z.object({ payment_ref: z.string().trim().max(120).nullable().optional() }).strict();

/** POST: mark an approved statement as paid. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const s = await salesScope(true, "billing");
  if (!s.ok) return s.res;
  const body = await parseBody(req, Paid);
  if (!body.ok) return body.res;
  try {
    const statement = await markStatementPaid(s.scope.dataId, await idParam(ctx), body.data, { userId: s.scope.userId });
    void recordAudit(s.scope, { action: "commission.paid", entity: "commission_statement", entityId: statement.id ?? "", after: { total_minor: statement.total_minor, currency: statement.currency, payment_ref: statement.payment_ref }, req });
    return NextResponse.json({ statement });
  } catch (err) {
    return salesError(err, "sales.statement.POST");
  }
}
