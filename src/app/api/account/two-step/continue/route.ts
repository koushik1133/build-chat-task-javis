import { NextResponse, type NextRequest } from "next/server";
import { isSafeRelativePath } from "@/lib/safe-next";
import { accountErrorResponse, requireAccount } from "@/lib/security/http";
import { RECOVERY_COOKIE } from "@/lib/security/two-step-policy";
import { publicRedirect } from "@/lib/supabase/callback";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET — leave the two step screen when nothing is owed. The middleware only knows what the auth server lists, so it
 * would keep sending someone back over an authenticator that does not count here; the hint cookie stops that.
 */
export async function GET(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get("next");
  const next = raw && isSafeRelativePath(raw) && !raw.startsWith("/auth/") && !raw.startsWith("/api/") && !raw.startsWith("/login") ? raw : "/home";
  try {
    await requireAccount();
    const res = NextResponse.redirect(publicRedirect(next, req));
    res.headers.set("cache-control", "no-store");
    res.cookies.set(RECOVERY_COOKIE, "1", { httpOnly: true, sameSite: "lax", path: "/", secure: process.env.NODE_ENV === "production", maxAge: 3600 });
    return res;
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED") return NextResponse.redirect(publicRedirect(`/login?next=${encodeURIComponent(next)}`, req));
    return accountErrorResponse(err, "account.two-step.continue");
  }
}
