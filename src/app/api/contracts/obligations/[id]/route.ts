import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { contractErrorResponse } from "@/lib/contracts/http";
import { deleteObligation, updateObligation } from "@/lib/contracts/obligations";
import { ObligationPatchSchema } from "@/lib/contracts/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, ObligationPatchSchema, 16_384);
    if (!body.ok) return body.res;
    return NextResponse.json({ obligation: await updateObligation(scope.dataId, id, body.data, scope.userId) });
  } catch (err) {
    return contractErrorResponse(err, "contracts.obligation.PATCH");
  }
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const { id } = await ctx.params;
    if (!(await deleteObligation(scope.dataId, id, scope.userId))) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return contractErrorResponse(err, "contracts.obligation.DELETE");
  }
}
