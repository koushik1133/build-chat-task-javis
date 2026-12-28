import { NextResponse, type NextRequest } from "next/server";
import { openStatementDetail } from "@/lib/sales/commissions";
import { salesError, salesScope } from "@/lib/sales/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?member=&period=&currency=: the lines of a statement nobody approved yet. */
export async function GET(req: NextRequest) {
  const s = await salesScope(false);
  if (!s.ok) return s.res;
  try {
    const p = new URL(req.url).searchParams;
    const member = s.scope.can("billing", true) ? (p.get("member") ?? s.scope.userId).slice(0, 100) : s.scope.userId;
    return NextResponse.json({ statement: await openStatementDetail(s.scope.dataId, { member, period: p.get("period") ?? "", currency: (p.get("currency") ?? "").toUpperCase().slice(0, 3) }) });
  } catch (err) {
    return salesError(err, "sales.statements.open");
  }
}
