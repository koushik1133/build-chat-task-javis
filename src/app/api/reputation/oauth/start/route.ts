import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { reputationError } from "@/lib/reputation/errors";
import { REVIEW_STATE_COOKIE, createReviewState, reviewRedirectUri } from "@/lib/reputation/oauth";
import { reviewProvider } from "@/lib/reputation/sources";
import { isEncryptionConfigured } from "@/lib/secure-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET: send the owner to the consent screen with a signed state bound to this org. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "settings", edit: true });
    const p = reviewProvider("google");
    if (!p?.configured() || !isEncryptionConfigured()) return NextResponse.redirect(new URL("/reputation?tab=sources&error=not_configured", req.nextUrl.origin));
    const state = createReviewState(scope.dataId);
    const res = NextResponse.redirect(p.authorizeUrl(state, reviewRedirectUri(req.url)));
    res.cookies.set(REVIEW_STATE_COOKIE, state, { httpOnly: true, sameSite: "lax", secure: req.nextUrl.protocol === "https:", path: "/api/reputation/oauth", maxAge: 600 });
    return res;
  } catch (err) {
    return reputationError(err, "reputation.oauth.start");
  }
}
