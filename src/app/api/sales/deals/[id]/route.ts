import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { deleteDeal, getDealDetail, requireDeal, updateDeal } from "@/lib/sales/deals";
import { idParam, salesError, salesScope } from "@/lib/sales/http";
import { DealPatchSchema } from "@/lib/sales/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  const s = await salesScope(false);
  if (!s.ok) return s.res;
  try {
    return NextResponse.json({ deal: await getDealDetail(s.scope.dataId, await idParam(ctx)) });
  } catch (err) {
    return salesError(err, "sales.deal.GET");
  }
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  const body = await parseBody(req, DealPatchSchema);
  if (!body.ok) return body.res;
  try {
    const id = await idParam(ctx);
    const before = await requireDeal(s.scope.dataId, id);
    const deal = await updateDeal(s.scope.dataId, id, body.data);
    void recordAudit(s.scope, { action: "deal.update", entity: "deal", entityId: id, before: { value_minor: before.value_minor, owner: before.owner_user_id, expected_close: before.expected_close }, after: { value_minor: deal.value_minor, owner: deal.owner_user_id, expected_close: deal.expected_close }, req });
    return NextResponse.json({ deal });
  } catch (err) {
    return salesError(err, "sales.deal.PATCH");
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  try {
    const id = await idParam(ctx);
    await deleteDeal(s.scope.dataId, id);
    void recordAudit(s.scope, { action: "deal.delete", entity: "deal", entityId: id, req });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return salesError(err, "sales.deal.DELETE");
  }
}
