import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId } from "@/lib/recruiting/http";
import { applicationAccess } from "@/lib/recruiting/access";
import { summariseApplication } from "@/lib/recruiting/ai";
import { rateLimitAsync } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/recruiting/applications/[id]/summary — metered AI draft summary +
 * fit notes. Candidate material is untrusted-wrapped; the result is stored as a
 * draft and never changes the application's stage.
 */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await hrScope({ area: null, edit: false, bucket: "recruiting" });
  if (!s.ok) return s.res;
  if (!(await rateLimitAsync(`recruiting:ai:${s.scope.userId}`, 20, 60 * 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  try {
    const id = await paramId(ctx);
    await applicationAccess(s.scope, id);
    return NextResponse.json({ summary: await summariseApplication(s.scope.dataId, id, s.scope.userId) });
  } catch (err) {
    return hrError(err, "recruiting.summary.POST");
  }
}
