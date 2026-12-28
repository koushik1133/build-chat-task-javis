import { NextResponse, type NextRequest } from "next/server";
import { parseBody } from "@/lib/money/http";
import { editableClaim } from "@/lib/spend/access";
import { idParam, spendContext, spendError } from "@/lib/spend/http";
import { deleteItem, getClaimDetail, replaceItem } from "@/lib/spend/store";
import { ItemInputSchema } from "@/lib/spend/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; itemId: string }> };

/** PUT /api/spend/claims/[id]/items/[itemId] — replace a line on a draft claim. */
export async function PUT(req: NextRequest, ctx: Ctx) {
  const s = await spendContext(req, { write: true });
  if (!s.ok) return s.res;
  const body = await parseBody(req, ItemInputSchema, 16_384);
  if (!body.ok) return body.res;
  try {
    const [id, itemId] = [await idParam(ctx), await idParam(ctx, "itemId")];
    await editableClaim(s.ctx.scope.dataId, id, s.ctx.viewer);
    const item = await replaceItem(s.ctx.scope.dataId, id, itemId, body.data);
    return NextResponse.json({ item, claim: await getClaimDetail(s.ctx.scope.dataId, id, s.ctx.viewer) });
  } catch (err) {
    return spendError(err, "spend.item.PUT");
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const s = await spendContext(req, { write: true });
  if (!s.ok) return s.res;
  try {
    const [id, itemId] = [await idParam(ctx), await idParam(ctx, "itemId")];
    await editableClaim(s.ctx.scope.dataId, id, s.ctx.viewer);
    const ok = await deleteItem(s.ctx.scope.dataId, id, itemId);
    return ok ? NextResponse.json({ claim: await getClaimDetail(s.ctx.scope.dataId, id, s.ctx.viewer) }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return spendError(err, "spend.item.DELETE");
  }
}
