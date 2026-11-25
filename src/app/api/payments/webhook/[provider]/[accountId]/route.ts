import { NextResponse, type NextRequest } from "next/server";
import { withRequestContext } from "@/lib/log/context";
import { processAccountWebhook } from "@/lib/payments/webhook";
import { clientIp, rateLimitAsync, readCappedText } from "@/lib/request-limits";

export const runtime = "nodejs";

const MAX_BODY = 256 * 1024;

/**
 * Events of one workspace's own payment account. Verified with that account's secret before anything is parsed;
 * only records of that workspace can change.
 */
async function postHandler(req: NextRequest, ctx: { params: Promise<{ provider: string; accountId: string }> }) {
  const { provider, accountId } = await ctx.params;
  // Generous for a provider's delivery burst; it stops a flood of forged calls from costing database reads.
  if (!(await rateLimitAsync(`paywebhook:${accountId.slice(0, 64)}:${clientIp(req)}`, 600, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  const raw = await readCappedText(req, MAX_BODY);
  if (raw === null) return NextResponse.json({ error: "payload_too_large" }, { status: 413 });
  try {
    const out = await processAccountWebhook(provider, accountId, raw, req.headers);
    return NextResponse.json(out.body, { status: out.status });
  } catch (err) {
    console.error("[payments.account-webhook]", err instanceof Error ? err.message : "error");
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}

export const POST = withRequestContext(postHandler);
