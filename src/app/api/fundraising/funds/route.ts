import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { DesignationInputSchema, createDesignation, listDesignations } from "@/lib/fundraising/campaigns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/fundraising/funds — designations donors can give to. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    return NextResponse.json({ funds: await listDesignations(scope.dataId) });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.funds.GET");
  }
}

/** POST /api/fundraising/funds */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, DesignationInputSchema);
    if (!body.ok) return body.res;
    const fund = await createDesignation(scope.dataId, body.data);
    await recordAudit(scope, { action: "fund_designation.create", entity: "fund_designation", entityId: fund.id, after: { name: fund.name, restricted: fund.restricted }, req });
    return NextResponse.json({ fund }, { status: 201 });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.funds.POST");
  }
}
