import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { reputationError } from "@/lib/reputation/errors";
import { REVIEW_STATE_COOKIE, reviewRedirectUri, verifyReviewState } from "@/lib/reputation/oauth";
import { reviewProvider, storeConnection } from "@/lib/reputation/sources";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function back(req: NextRequest, params: Record<string, string>): NextResponse {
  const url = new URL("/reputation", req.nextUrl.origin);
  url.searchParams.set("tab", "sources");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = NextResponse.redirect(url);
  res.cookies.set(REVIEW_STATE_COOKIE, "", { httpOnly: true, path: "/api/reputation/oauth", maxAge: 0 });
  return res;
}

/** GET: return leg. The state must be ours, fresh, in the cookie and minted for this org. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "settings", edit: true });
    const q = req.nextUrl.searchParams;
    const code = q.get("code");
    if (q.get("error")) return back(req, { error: "declined" });
    if (!code || code.length > 2000 || !verifyReviewState(q.get("state"), req.cookies.get(REVIEW_STATE_COOKIE)?.value, scope.dataId)) return back(req, { error: "invalid_state" });
    const p = reviewProvider("google");
    if (!p) return back(req, { error: "not_configured" });
    try {
      const id = await storeConnection(scope.dataId, "google", await p.exchangeCode(code, reviewRedirectUri(req.url)));
      await recordAudit(scope, { action: "review_source.connect", entity: "review_source", entityId: id, req });
      return back(req, { connected: id });
    } catch (err) {
      console.error("[reputation/oauth] exchange failed:", err instanceof Error ? err.message : err);
      return back(req, { error: "exchange_failed" });
    }
  } catch (err) {
    return reputationError(err, "reputation.oauth.callback");
  }
}
