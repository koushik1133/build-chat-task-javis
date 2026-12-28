import { NextResponse, type NextRequest } from "next/server";
import { parseBody } from "@/lib/money/http";
import { idParam, salesError, salesScope } from "@/lib/sales/http";
import { deleteRule, markStale, updateRule } from "@/lib/sales/scoring";
import { ScoreRuleSchema } from "@/lib/sales/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  const body = await parseBody(req, ScoreRuleSchema);
  if (!body.ok) return body.res;
  try {
    const rules = await updateRule(s.scope.dataId, await idParam(ctx), body.data);
    await markStale(s.scope.dataId);
    return NextResponse.json({ rules });
  } catch (err) {
    return salesError(err, "sales.rule.PATCH");
  }
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  try {
    const rules = await deleteRule(s.scope.dataId, await idParam(ctx));
    await markStale(s.scope.dataId);
    return NextResponse.json({ rules });
  } catch (err) {
    return salesError(err, "sales.rule.DELETE");
  }
}
