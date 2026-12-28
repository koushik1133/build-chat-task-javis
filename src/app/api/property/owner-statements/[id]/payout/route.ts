import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { z } from "zod";
import { recordPayout } from "@/lib/property/owners";
import { isYmd } from "@/lib/property/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ method: z.enum(["bank", "cash"]), reference: z.string().trim().max(100).nullable().optional(), paid_on: z.string().refine(isYmd, "Expected a YYYY-MM-DD date") }).strict();

type Ctx = { params: Promise<{ id: string }> };

/** Record that the owner was paid. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const statement = await recordPayout(scope.dataId, id, body.data, scope.userId);
    await recordAudit(scope, { action: "owner_statement.payout", entity: "prop_owner_statement", entityId: id, after: { amount_minor: statement.payable_minor, method: body.data.method }, req });
    return NextResponse.json({ statement }, { status: 201 });
  } catch (err) {
    return propertyErrorResponse(err, "property.owner-statements.[id].payout.POST");
  }
}
