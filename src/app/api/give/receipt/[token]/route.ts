import { NextResponse, type NextRequest } from "next/server";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import { withRequestContext } from "@/lib/log/context";
import { logger } from "@/lib/log/logger";
import { pdfResponse } from "@/lib/pdf/documents";
import { NO_STORE } from "@/lib/fundraising/http";
import { buildReceiptPdf, receiptByToken } from "@/lib/fundraising/receipts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/give/receipt/[token] — the donor's receipt PDF (token from the receipt email; only its hash is stored). */
async function getHandler(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  if (!(await rateLimitAsync(`give:receipt:${clientIp(req)}`, 30, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });
  try {
    const { token } = await ctx.params;
    const r = await receiptByToken(token);
    if (!r) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const built = await buildReceiptPdf(r.user_id, r);
    return pdfResponse({ ...built, signed: false }, "inline");
  } catch (err) {
    logger.error("give receipt failed", { err: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "internal_error" }, { status: 500, headers: NO_STORE });
  }
}

export const GET = withRequestContext(getHandler);
