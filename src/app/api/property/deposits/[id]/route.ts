import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { refundOnRequestKey } from "@/lib/money/refund-request";
import { propertyErrorResponse } from "@/lib/property/http";
import { getDeposit, listDepositEntries, releaseDeposit, syncDeposit } from "@/lib/property/deposits";
import { DepositRelease } from "@/lib/property/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** One deposit and what was released. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { id } = await ctx.params;
    const found = await getDeposit(scope.dataId, id);
    if (!found) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ deposit: await syncDeposit(scope.dataId, found), entries: await listDepositEntries(scope.dataId, id) });
  } catch (err) {
    return propertyErrorResponse(err, "property.deposits.[id].GET");
  }
}

/** Refund some of it, or use it to settle a charge. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, DepositRelease);
    if (!body.ok) return body.res;
    const { request_key, ...input } = body.data;
    return await refundOnRequestKey({ dataId: scope.dataId, requestKey: request_key, target: `prop-deposit:${id}`, input, fail: (e) => propertyErrorResponse(e, "property.deposits.[id].POST") }, async (sent) => {
      const out = await releaseDeposit(scope.dataId, id, input, scope.userId, { onSent: sent });
      await recordAudit(scope, { action: "deposit.release", entity: "prop_deposit", entityId: id, after: { kind: input.kind, amount_minor: input.amount_minor, note: input.note }, req });
      return { status: 201, body: out };
    });
  } catch (err) {
    return propertyErrorResponse(err, "property.deposits.[id].POST");
  }
}
