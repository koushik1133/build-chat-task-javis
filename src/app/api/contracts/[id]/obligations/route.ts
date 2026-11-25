import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { contractErrorResponse } from "@/lib/contracts/http";
import { createObligation, listObligations } from "@/lib/contracts/obligations";
import { ObligationCreateSchema } from "@/lib/contracts/schemas";
import { requireContract } from "@/lib/contracts/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    const { id } = await ctx.params;
    await requireContract(scope.dataId, id);
    return NextResponse.json({ obligations: await listObligations(scope.dataId, id) });
  } catch (err) {
    return contractErrorResponse(err, "contracts.obligations.GET");
  }
}

/** POST — add an obligation / key date (manual, or a confirmed AI suggestion with source "extracted"). */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, ObligationCreateSchema, 16_384);
    if (!body.ok) return body.res;
    return NextResponse.json({ obligation: await createObligation(scope.dataId, id, body.data, scope.userId) }, { status: 201 });
  } catch (err) {
    return contractErrorResponse(err, "contracts.obligations.POST");
  }
}
