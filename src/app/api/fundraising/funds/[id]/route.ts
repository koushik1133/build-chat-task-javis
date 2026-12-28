import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { DesignationInputSchema, updateDesignation } from "@/lib/fundraising/campaigns";
import { partialOf } from "@/lib/validation/partial";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Patch = partialOf(DesignationInputSchema).strict();

/** PATCH /api/fundraising/funds/[id] */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, Patch);
    if (!body.ok) return body.res;
    const fund = await updateDesignation(scope.dataId, id, body.data);
    await recordAudit(scope, { action: "fund_designation.update", entity: "fund_designation", entityId: id, after: { ...body.data }, req });
    return NextResponse.json({ fund });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.fund.PATCH");
  }
}
