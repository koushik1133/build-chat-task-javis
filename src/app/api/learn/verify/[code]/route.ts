import { NextResponse, type NextRequest } from "next/server";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import { verifyCertificate } from "@/lib/learning/certificates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ code: string }> };

/** GET /api/learn/verify/[code] — public certificate verification (30 / minute / IP). */
export async function GET(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimitAsync(`learn:verify:${clientIp(req)}`, 30, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  try {
    const { code } = await ctx.params;
    const v = await verifyCertificate(code);
    if (!v) return NextResponse.json({ error: "not_found", valid: false }, { status: 404 });
    return NextResponse.json({ certificate: v }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[learn] verify failed:", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
