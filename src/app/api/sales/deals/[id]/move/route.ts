import { NextResponse, type NextRequest } from "next/server";
import { parseBody } from "@/lib/money/http";
import { moveDeal } from "@/lib/sales/deals";
import { idParam, salesError, salesScope } from "@/lib/sales/http";
import { MoveDealSchema } from "@/lib/sales/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  const body = await parseBody(req, MoveDealSchema);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ deal: await moveDeal(s.scope.dataId, await idParam(ctx), body.data, s.scope.userId) });
  } catch (err) {
    return salesError(err, "sales.deal.move");
  }
}
