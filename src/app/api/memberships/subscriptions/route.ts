import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { planGate } from "@/lib/plans/http";
import { memberErrorResponse } from "@/lib/memberships/http";
import { SUB_STATUSES, type SubStatus } from "@/lib/memberships/pure";
import { AddMemberSchema, addMember } from "@/lib/memberships/subscriptions";
import { getSubscription, listSubscriptions } from "@/lib/memberships/store";
import { normaliseCursor, page, parseListParams } from "@/lib/public-api/pagination";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/memberships/subscriptions?status=&plan_id=&q=&cursor=&limit= */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const url = new URL(req.url);
    const list = parseListParams(url, { limit: 50 });
    if (list.badCursor) return NextResponse.json({ error: "invalid cursor" }, { status: 400 });
    const status = url.searchParams.get("status");
    if (status && !(SUB_STATUSES as readonly string[]).includes(status)) return NextResponse.json({ error: "invalid status" }, { status: 400 });
    const rows = await listSubscriptions(scope.dataId, {
      status: (status as SubStatus | null) || null,
      planId: url.searchParams.get("plan_id"),
      q: list.q,
      cursor: list.cursor,
      limit: list.limit + 1,
    });
    const pg = page(rows, list.limit, (r) => normaliseCursor({ created_at: r.created_at, id: r.id }));
    return NextResponse.json({ subscriptions: pg.data, next_cursor: pg.next_cursor });
  } catch (err) {
    return memberErrorResponse(err, "memberships.subscriptions.GET");
  }
}

/**
 * POST /api/memberships/subscriptions: staff add a member without the public sign-up page.
 * { plan_id, contact_id | contact{name,email}, start_date?, payment: invoice | cash | pay_link, reference? }
 */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const gate = await planGate(scope, { feature: "memberships" });
    if (gate) return gate;
    const body = await parseBody(req, AddMemberSchema);
    if (!body.ok) return body.res;
    const out = await addMember(scope.dataId, body.data);
    await recordAudit(scope, { action: "membership.added", entity: "customer_subscription", entityId: out.subscription_id, after: { plan_id: body.data.plan_id, payment: body.data.payment }, req });
    const subscription = await getSubscription(scope.dataId, out.subscription_id);
    return NextResponse.json({ subscription, pay_url: out.pay_url, invoice_id: out.invoice_id }, { status: 201 });
  } catch (err) {
    return memberErrorResponse(err, "memberships.subscriptions.POST");
  }
}
