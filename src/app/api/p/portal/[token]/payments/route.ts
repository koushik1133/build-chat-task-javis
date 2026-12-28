import { NextResponse, type NextRequest } from "next/server";
import { withRequestContext } from "@/lib/log/context";
import { logger } from "@/lib/log/logger";
import { parseBody } from "@/lib/money/http";
import { PayFlexError } from "@/lib/payment-plans/errors";
import { PortalPaymentActionSchema, portalPayments, runPortalPaymentAction } from "@/lib/payment-plans/portal";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import { resolveShareToken } from "@/lib/share-tokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };
const NO_STORE = { "Cache-Control": "no-store, max-age=0" } as const;

/** GET: the portal customer's deposits, payment plans and saved cards. */
async function getHandler(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimitAsync(`portal:${clientIp(req)}`, 60, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  try {
    const t = await resolveShareToken("portal", (await ctx.params).token);
    if (!t) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const links = (await rateLimitAsync(`portal-mint:${t.user_id}:${t.entity_id}`, 12, 3_600_000)).allowed;
    return NextResponse.json(await portalPayments(t.user_id, t.entity_id, { links }), { headers: NO_STORE });
  } catch (err) {
    logger.error("portal payments GET failed", { err: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/** POST { action: remove_card | pay_off | pay_next, id } */
async function postHandler(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimitAsync(`portal:${clientIp(req)}`, 60, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  try {
    const t = await resolveShareToken("portal", (await ctx.params).token);
    if (!t) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const body = await parseBody(req, PortalPaymentActionSchema, 2_048);
    if (!body.ok) return body.res;
    const out = await runPortalPaymentAction(t.user_id, t.entity_id, body.data);
    return NextResponse.json({ ok: true, ...out, ...(await portalPayments(t.user_id, t.entity_id, { links: false })) }, { headers: NO_STORE });
  } catch (err) {
    if (err instanceof PayFlexError) return NextResponse.json({ error: err.code, message: err.message }, { status: err.status });
    logger.error("portal payments POST failed", { err: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
