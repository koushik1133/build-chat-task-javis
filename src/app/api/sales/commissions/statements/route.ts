import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { accrueOrg, approveStatement, listStatements } from "@/lib/sales/commissions";
import { salesError, salesScope } from "@/lib/sales/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?period=YYYY-MM. People without the billing right see only their own. */
export async function GET(req: NextRequest) {
  const s = await salesScope(false);
  if (!s.ok) return s.res;
  try {
    const all = s.scope.can("billing", true);
    const period = new URL(req.url).searchParams.get("period") ?? new Date().toISOString().slice(0, 7);
    if (all) await accrueOrg(s.scope.dataId).catch((err: unknown) => console.error("[sales] accrual on read failed:", err));
    return NextResponse.json({ ...(await listStatements(s.scope.dataId, { period, member: all ? null : s.scope.userId })), can_manage: all });
  } catch (err) {
    return salesError(err, "sales.statements.GET");
  }
}

const Approve = z
  .object({
    member_user_id: z.string().trim().min(1).max(100),
    period_key: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
    expected_total_minor: z.number().int(),
  })
  .strict();

export async function POST(req: NextRequest) {
  const s = await salesScope(true, "billing");
  if (!s.ok) return s.res;
  const body = await parseBody(req, Approve);
  if (!body.ok) return body.res;
  try {
    const statement = await approveStatement(s.scope.dataId, body.data, { userId: s.scope.userId, isOwner: s.scope.isOwner });
    void recordAudit(s.scope, { action: "commission.approve", entity: "commission_statement", entityId: statement.id ?? "", after: { member: statement.member_user_id, period: statement.period_key, total_minor: statement.total_minor, currency: statement.currency }, req });
    return NextResponse.json({ statement }, { status: 201 });
  } catch (err) {
    return salesError(err, "sales.statements.POST");
  }
}
