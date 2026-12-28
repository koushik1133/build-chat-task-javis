import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { queryOne } from "@/lib/dsql";
import { emailTillGiftCard } from "@/lib/pos/giftcards";
import { paramId, parseBody, posError, posScope, posWriteLimit } from "@/lib/pos/http";
import { PosError } from "@/lib/pos/registers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ code: z.string().trim().min(8).max(40), to: z.string().trim().toLowerCase().email().max(320) }).strict();

/**
 * POST /api/pos/sales/[id]/gift-card/email { code, to } — email the code of a gift card sold on this sale. The code
 * must be sent back by the till (it is stored only as a hash) and must belong to this sale.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await posScope(true);
    const limited = await posWriteLimit(scope, "giftcard-email", 30);
    if (limited) return limited;
    const body = await parseBody(req, Body, 2_000);
    if (!body.ok) return body.res;
    const sale = await queryOne<{ order_id: string | null }>(`SELECT order_id FROM pos_sales WHERE id = $1 AND user_id = $2`, [await paramId(ctx), scope.dataId]);
    if (!sale?.order_id) throw new PosError(404, "not_found", "Sale not found");
    const sent = await emailTillGiftCard(scope.dataId, sale.order_id, body.data.code, body.data.to);
    return NextResponse.json({ ok: sent }, { status: 202 });
  } catch (err) {
    return posError(err, "pos.sales.id.gift-card.email.POST");
  }
}
