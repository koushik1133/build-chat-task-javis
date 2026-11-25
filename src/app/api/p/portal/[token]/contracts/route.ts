import { clientIp as trustedClientIp } from "@/lib/request-limits";
import { NextResponse, type NextRequest } from "next/server";
import { rateLimitAsync } from "@/lib/request-limits";
import { resolveShareToken } from "@/lib/share-tokens";
import { portalContracts } from "@/lib/contracts/portal";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ token: string }> };

/** GET /api/p/portal/[token]/contracts — the contact's signed / active contracts (whitelisted fields) with their signed-copy file ids. */
export async function GET(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimitAsync(`portal:contracts:${trustedClientIp(req)}`, 60, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  try {
    const { token } = await ctx.params;
    const t = await resolveShareToken("portal", token);
    if (!t) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ contracts: await portalContracts(t.user_id, t.entity_id) });
  } catch (err) {
    console.error("[portal] contracts failed:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
