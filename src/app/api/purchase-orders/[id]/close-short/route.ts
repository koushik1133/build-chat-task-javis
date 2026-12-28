import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { financeErrorResponse } from "@/lib/finance/http";
import { closePurchaseOrderShort } from "@/lib/procurement/purchase-orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BodySchema = z.object({ note: z.string().trim().max(1000).nullable().optional() }).strict();

/** POST /api/purchase-orders/[id]/close-short { note? } — close a part-received order: the rest will not arrive. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, BodySchema, 4_000);
    if (!body.ok) return body.res;
    const purchase_order = await closePurchaseOrderShort(scope.dataId, await paramId(ctx), { note: body.data.note ?? null });
    return NextResponse.json({ purchase_order });
  } catch (err) {
    return financeErrorResponse(err, "purchase-orders.id.close-short.POST");
  }
}
