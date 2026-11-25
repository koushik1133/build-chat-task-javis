import { NextResponse, type NextRequest } from "next/server";
import { parseBody } from "@/lib/money/http";
import { salesError, salesScope } from "@/lib/sales/http";
import { createRule, markStale } from "@/lib/sales/scoring";
import { ScoreRuleSchema } from "@/lib/sales/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  const body = await parseBody(req, ScoreRuleSchema);
  if (!body.ok) return body.res;
  try {
    const rules = await createRule(s.scope.dataId, body.data);
    await markStale(s.scope.dataId);
    return NextResponse.json({ rules }, { status: 201 });
  } catch (err) {
    return salesError(err, "sales.rules.POST");
  }
}
