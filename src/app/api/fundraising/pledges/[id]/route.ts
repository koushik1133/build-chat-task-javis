import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { cancelPledge } from "@/lib/fundraising/pledges";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ action: z.literal("cancel") }).strict();

/** POST /api/fundraising/pledges/[id] { action: "cancel" } */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const pledge = await cancelPledge(scope.dataId, id);
    await recordAudit(scope, { action: "fund_pledge.cancel", entity: "fund_pledge", entityId: id, after: { status: pledge.status }, req });
    return NextResponse.json({ pledge });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.pledge.POST");
  }
}
