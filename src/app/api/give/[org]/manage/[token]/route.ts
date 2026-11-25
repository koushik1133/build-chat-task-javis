import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { clientIp, rateLimitAsync, readCappedText } from "@/lib/request-limits";
import { withRequestContext } from "@/lib/log/context";
import { logger } from "@/lib/log/logger";
import { resolveOrgBySlug } from "@/lib/memberships/plans";
import { FundError, NO_STORE } from "@/lib/fundraising/http";
import { actOnRecurring, giftPayment, giftPayUrl, recurringByToken, startGiftCardSetup, toRecurringDTO, type RecurringRow } from "@/lib/fundraising/recurring";
import { finishSetup } from "@/lib/payments/setups";
import { appOrigin } from "@/lib/share-tokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ org: string; token: string }> };
const notFound = () => NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });

async function load(ctx: Ctx) {
  const { org: orgSlug, token } = await ctx.params;
  const [org, gift] = await Promise.all([resolveOrgBySlug(orgSlug), recurringByToken(token)]);
  if (!org || !gift || gift.user_id !== org.dataId) return null;
  return gift;
}

/** GET /api/give/[org]/manage/[token] — the donor's regular gift (from the link in their first thank-you). */
async function getHandler(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimitAsync(`give:manage:${clientIp(req)}`, 60, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });
  try {
    const g = await load(ctx);
    if (!g) return notFound();
    const d = toRecurringDTO(g);
    return NextResponse.json({ recurring: { amount_minor: d.amount_minor, currency: d.currency, interval: d.interval, status: d.status, next_charge_at: d.next_charge_at, started_at: d.started_at, ...(await giftPayment(g)) } }, { headers: NO_STORE });
  } catch (err) {
    logger.error("give manage get failed", { err: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "internal_error" }, { status: 500, headers: NO_STORE });
  }
}

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["cancel", "pause", "resume"]) }).strict(),
  z.object({ action: z.literal("save_card") }).strict(),
  z.object({ action: z.literal("finish_card"), setup: z.string().uuid() }).strict(),
  z.object({ action: z.literal("pay") }).strict(),
]);

/** Back to this very page: built from the token in the URL, never from the request body. */
function selfUrl(org: string, token: string): string {
  return `${appOrigin()}/give/${encodeURIComponent(org.toLowerCase())}/manage/${encodeURIComponent(token)}`;
}

async function payAction(ctx: Ctx, g: RecurringRow, a: { action: "save_card" | "pay" } | { action: "finish_card"; setup: string }): Promise<NextResponse> {
  if (a.action === "finish_card") {
    const res = await finishSetup(g.user_id, a.setup, { purpose: "gift_update", targetId: g.id });
    return res ? NextResponse.json({ status: res.status }, { headers: NO_STORE }) : notFound();
  }
  const { org, token } = await ctx.params;
  const url = a.action === "pay" ? await giftPayUrl(g, selfUrl(org, token)) : await startGiftCardSetup(g, selfUrl(org, token));
  return NextResponse.json({ url }, { headers: NO_STORE });
}

/** POST /api/give/[org]/manage/[token] { action: cancel | pause | resume | save_card | finish_card | pay } */
async function postHandler(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimitAsync(`give:manage:post:${clientIp(req)}`, 10, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });
  try {
    const text = await readCappedText(req, 1_024);
    if (text === null) return NextResponse.json({ error: "payload_too_large" }, { status: 413, headers: NO_STORE });
    let json: unknown;
    try {
      json = JSON.parse(text || "{}");
    } catch {
      return NextResponse.json({ error: "invalid_json" }, { status: 400, headers: NO_STORE });
    }
    const parsed = Body.safeParse(json);
    if (!parsed.success) return NextResponse.json({ error: "invalid_body" }, { status: 400, headers: NO_STORE });
    const g = await load(ctx);
    if (!g) return notFound();
    const a = parsed.data;
    if (a.action === "save_card" || a.action === "finish_card" || a.action === "pay") return await payAction(ctx, g, a);
    const d = await actOnRecurring(g.user_id, g.id, a.action);
    return NextResponse.json({ recurring: { amount_minor: d.amount_minor, currency: d.currency, interval: d.interval, status: d.status, next_charge_at: d.next_charge_at, started_at: d.started_at, ...(await giftPayment((await load(ctx)) ?? g)) } }, { headers: NO_STORE });
  } catch (err) {
    if (err instanceof FundError) return NextResponse.json({ error: err.code, detail: err.message }, { status: err.status, headers: NO_STORE });
    logger.error("give manage post failed", { err: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "internal_error" }, { status: 500, headers: NO_STORE });
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
