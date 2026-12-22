import { isSafeRelativePath } from "@/lib/safe-next";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { decodeSessionClaims, verifiedFactorCount } from "@/lib/security/claims";
import { RECOVERY_COOKIE, TWO_STEP_PATH } from "@/lib/security/two-step-policy";
import { publicRedirect } from "@/lib/supabase/callback";

type CookieToSet = { name: string; value: string; options?: CookieOptions };

function env(name: string): string {
  return process.env[name]?.trim() ?? "";
}

/** Routes that never require authentication. */
function isPublicPath(raw: string) {
  // "/events/" is the app page "/events", not a public page below it.
  const path = raw.length > 1 ? raw.replace(/\/+$/, "") || "/" : raw;
  if (path === "/" || path === "/login") return true;
  if (path.startsWith("/auth/")) return true;
  // Public token-scoped surfaces: shared quotes/invoices/pay links, client
  // portal, booking pages and invite acceptance (which handles sign-in itself).
  if (path.startsWith("/p/") || path.startsWith("/book/") || path.startsWith("/invite/")) return true;
  // Published sites: sandboxed static pages served to anyone.
  if (path.startsWith("/w/")) return true;
  if (path.startsWith("/help/") || path.startsWith("/careers/") || path.startsWith("/stay/") || path.startsWith("/homes/") || path.startsWith("/kitchen/") || path.startsWith("/dine/") || path.startsWith("/f/") || path.startsWith("/learn/") || path.startsWith("/give/") || path.startsWith("/events/") || path.startsWith("/tickets/") || path.startsWith("/checkin/") || path.startsWith("/shop/") || path.startsWith("/u/") || path.startsWith("/join/") || path.startsWith("/track/") || path.startsWith("/s/") || path.startsWith("/reviews/") || path === "/pricing" || path === "/services" || path.startsWith("/services/") || path === "/for" || path.startsWith("/for/") || path === "/how-it-connects" || path === "/integrations" || path === "/switch" || path === "/security" || path === "/contact" || path === "/sitemap.xml" || path === "/robots.txt" || path.startsWith("/opengraph-image") || path === "/privacy" || path === "/terms" || path.startsWith("/api/calendar/feed/") || path.startsWith("/m/") || path === "/offline" || path === "/widget-demo" || path === "/sw.js" || path === "/manifest.webmanifest") return true;
  // API routes enforce auth individually (requireUser, cron secret, public webhooks).
  if (path.startsWith("/api/")) return true;
  return false;
}

function forwardRequest(request: NextRequest, path: string) {
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-pathname", path);
  // Lets server layouts honour ?lang= on public pages.
  requestHeaders.set("x-search", request.nextUrl.search);
  return NextResponse.next({ request: { headers: requestHeaders } });
}

/** Session-bearing pages must never be served from a shared or back/forward cache. */
function denyCaching<T extends NextResponse>(res: T): T {
  res.headers.set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
  res.headers.set("Pragma", "no-cache");
  res.headers.set("Expires", "0");
  return res;
}

/** Expire every Supabase auth cookie present on the request. */
function clearSupabaseCookies<T extends NextResponse>(res: T, request: NextRequest): T {
  for (const cookie of request.cookies.getAll()) {
    if (cookie.name.startsWith("sb-")) {
      res.cookies.set(cookie.name, "", { maxAge: 0, path: "/", sameSite: "lax" });
    }
  }
  return res;
}

/** A redirect must not drop cookies set on the way (a refreshed session, the device id). */
function carryCookies<T extends NextResponse>(to: T, from: NextResponse): T {
  for (const c of from.cookies.getAll()) to.cookies.set(c);
  return to;
}

const DEVICE_RE = /^[a-f0-9]{32}$/;

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,64}$/;

/** Propagate/generate `x-request-id` on the forwarded request and echo it on the response. */
export async function updateSession(request: NextRequest) {
  const incoming = request.headers.get("x-request-id") ?? "";
  const reqId = REQUEST_ID_RE.test(incoming) ? incoming : crypto.randomUUID();
  try { request.headers.set("x-request-id", reqId); } catch { /* immutable headers: the response still carries the id */ }
  const res = await updateSessionInner(request);
  res.headers.set("x-request-id", reqId);
  return res;
}

async function updateSessionInner(request: NextRequest) {
  const path = request.nextUrl.pathname;
  let response = forwardRequest(request, path);

  const supabase = createServerClient(
    env("NEXT_PUBLIC_SUPABASE_URL"),
    env("NEXT_PUBLIC_SUPABASE_ANON_KEY"),
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (toSet: CookieToSet[]) => {
          toSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = forwardRequest(request, path);
          toSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  let user: { id: string; factors?: unknown } | null = null;
  let owesSecondStep = false;
  let hasSession = false;
  try {
    if (path.startsWith("/api/")) {
      // API routes are never refused here: each one checks sign in itself, and requireUser() asks the auth server on
      // every call, so asking here too only doubled the round trip. getSession() reads the cookie and calls the auth
      // server only to refresh a token that has expired or is about to. It proves nothing about who is calling.
      const { data } = await supabase.auth.getSession();
      hasSession = Boolean(data.session);
    } else {
      const { data } = await supabase.auth.getUser();
      user = data.user;
      hasSession = Boolean(user);
      if (user && verifiedFactorCount(user) > 0) {
        const { data: s } = await supabase.auth.getSession();
        const claims = decodeSessionClaims(s.session?.access_token);
        // Convenience redirect only. requireUser() and getServerSession() make the real decision, including whether a
        // recovery code let this session in, so a made-up cookie gains nothing but an error page.
        owesSecondStep = !(claims && claims.userId === user.id && claims.aal === "aal2") && !request.cookies.get(RECOVERY_COOKIE)?.value;
      }
    }
  } catch (err) {
    // Treat an auth backend failure as signed-out rather than crashing the edge.
    console.error("[middleware] supabase session check threw:", err);
    user = null;
    hasSession = false;
  }

  // A long-lived, random device id, so a sign in from a new device can be told apart from a known one.
  if (hasSession && !DEVICE_RE.test(request.cookies.get("kh_device")?.value ?? "")) {
    const id = crypto.randomUUID().replace(/-/g, "");
    request.cookies.set("kh_device", id);
    const refreshed = response.cookies.getAll();
    response = forwardRequest(request, path);
    for (const c of refreshed) response.cookies.set(c);
    response.cookies.set("kh_device", id, { httpOnly: true, sameSite: "lax", path: "/", secure: process.env.NODE_ENV === "production", maxAge: 400 * 24 * 60 * 60 });
  }

  if (isPublicPath(path)) {
    // Landing on /login straight after sign-out: make sure no stale sb-*
    // cookie can resurrect the session, and never cache this response.
    if (path === "/login" && request.nextUrl.searchParams.get("signed_out") === "1") {
      return denyCaching(clearSupabaseCookies(forwardRequest(request, path), request));
    }
    if (user && path === "/login") {
      const next = request.nextUrl.searchParams.get("next");
      const dest =
        next && isSafeRelativePath(next) && !next.startsWith("/login")
          ? next
          : "/home";
      if (owesSecondStep) return denyCaching(carryCookies(NextResponse.redirect(publicRedirect(`${TWO_STEP_PATH}?next=${encodeURIComponent(dest)}`, request)), response));
      return carryCookies(NextResponse.redirect(publicRedirect(dest, request)), response);
    }
    return response;
  }

  if (!user) {
    const redirect = NextResponse.redirect(
      publicRedirect(`/login?next=${encodeURIComponent(path + request.nextUrl.search)}`, request)
    );
    return denyCaching(clearSupabaseCookies(redirect, request));
  }

  if (owesSecondStep) {
    return denyCaching(carryCookies(NextResponse.redirect(publicRedirect(`${TWO_STEP_PATH}?next=${encodeURIComponent(path + request.nextUrl.search)}`, request)), response));
  }

  return denyCaching(response);
}
