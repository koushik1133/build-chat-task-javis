import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { contractErrorResponse } from "@/lib/contracts/http";
import { deleteSavedView } from "@/lib/contracts/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    const { id } = await ctx.params;
    if (!(await deleteSavedView(scope.dataId, scope.userId, id))) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return contractErrorResponse(err, "contracts.view.DELETE");
  }
}
