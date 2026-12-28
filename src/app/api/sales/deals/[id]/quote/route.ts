import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { LineItemsSchema } from "@/lib/money/items";
import { parseBody } from "@/lib/money/http";
import { createQuoteFromDeal } from "@/lib/sales/deals";
import { idParam, missingArea, salesError, salesScope } from "@/lib/sales/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ items: LineItemsSchema.optional() }).strict();

/** POST /api/sales/deals/[id]/quote: draft quote from the deal (needs the billing right too). */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  const denied = missingArea(s.scope, "billing", true);
  if (denied) return denied;
  const body = await parseBody(req, Body);
  if (!body.ok) return body.res;
  try {
    const id = await idParam(ctx);
    const out = await createQuoteFromDeal(s.scope.dataId, id, body.data);
    void recordAudit(s.scope, { action: "deal.quote", entity: "deal", entityId: id, after: out, req });
    return NextResponse.json(out, { status: 201 });
  } catch (err) {
    return salesError(err, "sales.deal.quote");
  }
}
