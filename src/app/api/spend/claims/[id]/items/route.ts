import { NextResponse, type NextRequest } from "next/server";
import { parseBody } from "@/lib/money/http";
import { editableClaim } from "@/lib/spend/access";
import { idParam, spendContext, spendError } from "@/lib/spend/http";
import { addItem, getClaimDetail } from "@/lib/spend/store";
import { ItemInputSchema } from "@/lib/spend/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/spend/claims/[id]/items — add a receipt line, mileage or per diem (computed from the policy). */
export async function POST(req: NextRequest, ctx: Ctx) {
  const s = await spendContext(req, { write: true });
  if (!s.ok) return s.res;
  const body = await parseBody(req, ItemInputSchema, 16_384);
  if (!body.ok) return body.res;
  try {
    const id = await idParam(ctx);
    await editableClaim(s.ctx.scope.dataId, id, s.ctx.viewer);
    const item = await addItem(s.ctx.scope.dataId, id, body.data);
    const claim = await getClaimDetail(s.ctx.scope.dataId, id, s.ctx.viewer);
    return NextResponse.json({ item, claim }, { status: 201 });
  } catch (err) {
    return spendError(err, "spend.items.POST");
  }
}
