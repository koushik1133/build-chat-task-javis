import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { actOnRecurring } from "@/lib/fundraising/recurring";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ action: z.enum(["cancel", "pause", "resume", "retry"]) }).strict();

/** POST /api/fundraising/recurring/[id] { action: cancel | pause | resume | retry } */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const gift = await actOnRecurring(scope.dataId, id, body.data.action);
    await recordAudit(scope, { action: `fund_recurring.${body.data.action}`, entity: "fund_recurring_gift", entityId: id, after: { status: gift.status }, req });
    return NextResponse.json({ recurring: gift });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.recurring.POST");
  }
}
