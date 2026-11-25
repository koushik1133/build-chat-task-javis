import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { clientIp, rateLimitAsync, readCappedText } from "@/lib/request-limits";
import { withRequestContext } from "@/lib/log/context";
import { logger } from "@/lib/log/logger";
import { resolveOrgBySlug } from "@/lib/memberships/plans";
import { FundError, NO_STORE } from "@/lib/fundraising/http";
import { actOnRecurring, recurringByToken, toRecurringDTO } from "@/lib/fundraising/recurring";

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
    return NextResponse.json({ recurring: { amount_minor: d.amount_minor, currency: d.currency, interval: d.interval, status: d.status, next_charge_at: d.next_charge_at, started_at: d.started_at } }, { headers: NO_STORE });
  } catch (err) {
    logger.error("give manage get failed", { err: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "internal_error" }, { status: 500, headers: NO_STORE });
  }
}

const Body = z.object({ action: z.enum(["cancel", "pause", "resume"]) }).strict();

/** POST /api/give/[org]/manage/[token] { action: cancel | pause | resume } */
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
    const d = await actOnRecurring(g.user_id, g.id, parsed.data.action);
    return NextResponse.json({ recurring: { amount_minor: d.amount_minor, currency: d.currency, interval: d.interval, status: d.status, next_charge_at: d.next_charge_at, started_at: d.started_at } }, { headers: NO_STORE });
  } catch (err) {
    if (err instanceof FundError) return NextResponse.json({ error: err.code, detail: err.message }, { status: err.status, headers: NO_STORE });
    logger.error("give manage post failed", { err: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "internal_error" }, { status: 500, headers: NO_STORE });
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
