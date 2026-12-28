import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { updateClause } from "@/lib/contracts/clauses";
import { contractErrorResponse } from "@/lib/contracts/http";
import { ClausePatchSchema } from "@/lib/contracts/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** PATCH — edit, approve, or archive (`archived: true`) a library clause. Clauses are archived, never deleted, so old templates stay explainable. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, ClausePatchSchema, 128_000);
    if (!body.ok) return body.res;
    if (body.data.approved !== undefined && !["owner", "admin", "manager"].includes(scope.role)) {
      return NextResponse.json({ error: "forbidden", detail: "Only owners, admins and managers can approve library clauses" }, { status: 403 });
    }
    return NextResponse.json({ clause: await updateClause(scope.dataId, id, body.data, scope.userId) });
  } catch (err) {
    return contractErrorResponse(err, "contracts.clause.PATCH");
  }
}
