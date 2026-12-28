import { NextResponse, type NextRequest } from "next/server";
import { pdfResponse } from "@/lib/pdf/documents";
import { publicRateLimit } from "@/lib/money/http";
import { buildReceipt, resolveReceiptToken } from "@/lib/pos/receipts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/p/receipt/[token] — public receipt PDF behind a share token. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  try {
    const limited = await publicRateLimit(req, "receipt", 60);
    if (limited) return limited;
    const { token } = await ctx.params;
    const hit = await resolveReceiptToken(token);
    if (!hit) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return pdfResponse(await buildReceipt(hit.dataId, hit.sale), "inline");
  } catch (err) {
    console.error("[p.receipt]", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
