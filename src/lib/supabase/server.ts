import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { createHash } from "crypto";
import { createClient as createSupabaseClient, type User } from "@supabase/supabase-js";
import { cookies, headers } from "next/headers";
import { decodeSessionClaims, verifiedFactorIds, type SessionClaims } from "@/lib/security/claims";
import { DEVICE_COOKIE, noteSession } from "@/lib/security/devices";
import { loadSessionState, setTwoStepMirror, type SessionState } from "@/lib/security/session-state";
import { requestMemo } from "@/lib/request-cache";
import { challengeNeeded, TwoStepError, type SessionFacts } from "@/lib/security/two-step-policy";

type CookieToSet = { name: string; value: string; options?: CookieOptions };

function env(name: string): string {
  return process.env[name]?.trim() ?? "";
}

export async function createClient() {
  const cookieStore = await cookies();
  return createServerClient(
    env("NEXT_PUBLIC_SUPABASE_URL"),
    env("NEXT_PUBLIC_SUPABASE_ANON_KEY"),
    {
      cookies: {
        getAll: () => cookieStore.getAll(),
        setAll: (toSet: CookieToSet[]) => {
          try {
            toSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // Server Components cannot write cookies — safe to ignore.
          }
        },
      },
    }
  );
}

/** Second-factor facts about the current session, plus its id for sign-out and step-up bookkeeping. */
export interface SessionSecurity extends SessionFacts {
  sessionId: string | null;
  lastAuthAt: number | null;
  lastSecondFactorAt: number | null;
  stepUpUntil: number | null;
}

/**
 * Does this account have a second factor that counts? Only authenticators added through this app do, so a borrowed
 * session cannot lock the owner out with its own. When our records cannot be read, every factor counts.
 */
function hasOwnFactor(user: User, state: SessionState | null): boolean {
  const ids = verifiedFactorIds(user);
  return state ? ids.some((id) => state.factorIds.includes(id)) : ids.length > 0;
}

/** Signed out from another device, or by "sign out everywhere" before this session was ever seen here. */
function isRevoked(claims: SessionClaims | null, state: SessionState | null): boolean {
  if (!state) return false;
  if (state.revoked) return true;
  if (state.signedOutBefore === null || (claims?.sessionId && claims.sessionId === state.signedOutExcept)) return false;
  return !claims || claims.signedInAt === null || claims.signedInAt < state.signedOutBefore;
}

function securityFacts(claims: SessionClaims | null, state: SessionState | null, hasFactor: boolean): SessionSecurity {
  const secondFactorAt = state?.secondFactorAt ?? null;
  return {
    hasFactor,
    // The token alone is not enough: `aal2` can be reached at the auth server with a factor this app never accepted.
    aal: claims?.aal === "aal2" && secondFactorAt !== null ? "aal2" : "aal1",
    viaSso: claims?.viaSso ?? false,
    recoveryUntil: state?.recoveryUntil ?? null,
    sessionId: claims?.sessionId ?? null,
    lastAuthAt: claims?.lastAuthAt ?? null,
    lastSecondFactorAt: secondFactorAt,
    stepUpUntil: state?.stepUpUntil ?? null,
  };
}

/** Record the sign in (device list, new device alert). Best effort; skipped outside a request. */
async function noteCurrentSession(claims: SessionClaims | null, state: SessionState | null): Promise<void> {
  if (!claims?.sessionId || !state) return;
  try {
    const [h, jar] = await Promise.all([headers(), cookies()]);
    await noteSession(
      { userId: claims.userId, email: claims.email, sessionId: claims.sessionId, device: jar.get(DEVICE_COOKIE)?.value ?? null, headers: h },
      { known: state.known, lastSeenAt: state.lastSeenAt }
    );
  } catch {
    /* no request context */
  }
}

const VERIFIED_TTL_MS = 30_000;
const verifiedTokens = new Map<string, { user: User; until: number }>();
const tokenKey = (token: string) => createHash("sha256").update(token).digest("hex");

function rememberVerified(token: string | null | undefined, user: User): void {
  if (!token) return;
  if (verifiedTokens.size > 2000) verifiedTokens.clear();
  verifiedTokens.set(tokenKey(token), { user, until: Date.now() + VERIFIED_TTL_MS });
}

/**
 * The person this access token really belongs to, as the auth server sees it. Public pages reach this code without the
 * middleware refusing anybody, so decoding the token is never enough. Accepted tokens are remembered for half a minute.
 */
async function verifiedUser(token: string): Promise<User | null> {
  const hit = verifiedTokens.get(tokenKey(token));
  if (hit && hit.until > Date.now()) return hit.user;
  const { data } = await (await createClient()).auth.getUser(token);
  if (!data?.user) return null;
  rememberVerified(token, data.user);
  return data.user;
}

/** Why `getServerSession()` would return null. */
export type SessionGate = "ok" | "signed_out" | "revoked" | "challenge";

async function readSession() {
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return { gate: "signed_out" as const, session: null, security: null };
  // `session.user` is plain cookie JSON that the browser can edit, and so is the token until its signature was checked.
  // The identity comes from the auth server, and a cookie that disagrees with its own token is refused.
  const claims = decodeSessionClaims(session.access_token);
  if (!claims || claims.userId !== session.user?.id) return { gate: "signed_out" as const, session: null, security: null };
  const user = await verifiedUser(session.access_token);
  if (!user || user.id !== claims.userId) return { gate: "signed_out" as const, session: null, security: null };
  const state = await loadSessionState(claims.userId, claims.sessionId);
  if (isRevoked(claims, state)) return { gate: "revoked" as const, session: null, security: null };
  const security = securityFacts(claims, state, (state?.twoStepEnabled ?? false) || hasOwnFactor(user, state));
  if (challengeNeeded(security)) return { gate: "challenge" as const, session: null, security };
  await noteCurrentSession(claims, state);
  return { gate: "ok" as const, session: {
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      expires_in: session.expires_in,
      expires_at: session.expires_at,
      token_type: session.token_type,
      user,
    }, security };
}

/**
 * A page render asks more than once (layout, then page, then "why not?"), and gets one answer. Per render only: route
 * handlers do not use these two, and requireUser() below never goes through it.
 */
const pageSession = requestMemo(readSession);

/**
 * Read the current session from the cookie store.
 * The token is checked with the auth server (briefly remembered) — safe for Server Components and layouts.
 * Returns null if not logged in, signed out remotely, or still owing the second step.
 */
export async function getServerSession() {
  return (await pageSession()).session;
}

/** What to do with this visitor on a page: continue, sign in, sign in again, or finish two step sign in. */
export async function getSessionGate(): Promise<SessionGate> {
  return (await pageSession()).gate;
}

/** Second-factor facts of the current session; null when there is none. */
export async function getSessionSecurity(): Promise<(SessionSecurity & { userId: string }) | null> {
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession();
  const claims = decodeSessionClaims(session?.access_token);
  if (!session || !claims) return null;
  const user = await verifiedUser(session.access_token);
  if (!user || user.id !== claims.userId) return null;
  const state = await loadSessionState(claims.userId, claims.sessionId);
  if (isRevoked(claims, state)) return null;
  return { ...securityFacts(claims, state, (state?.twoStepEnabled ?? false) || hasOwnFactor(user, state)), userId: claims.userId };
}

/**
 * Service-role client — bypasses RLS. Only use in trusted server code.
 */
export function createAdminClient() {
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  return createSupabaseClient(
    env("NEXT_PUBLIC_SUPABASE_URL"),
    serviceKey,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );
}

export interface RequireUserOptions {
  /** Only for the two step endpoints themselves: accept a session that still owes its second step. */
  allowPendingTwoStep?: boolean;
}

/**
 * Require an authenticated user in API routes.
 * Uses getUser() (validates with Supabase server) for API security.
 * Throws "UNAUTHORIZED" if no valid session or it was signed out remotely, and
 * TwoStepError when the account has a second factor this session has not used.
 */
export async function requireUser(opts: RequireUserOptions = {}) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("UNAUTHORIZED");

  // The token getUser() just validated; a token for anyone else proves nothing.
  const { data } = await supabase.auth.getSession();
  const decoded = decodeSessionClaims(data?.session?.access_token);
  const claims = decoded && decoded.userId === user.id ? decoded : null;
  const state = await loadSessionState(user.id, claims?.sessionId ?? null);
  if (claims) rememberVerified(data?.session?.access_token, user);
  if (isRevoked(claims, state)) throw new Error("UNAUTHORIZED");

  const hasFactor = hasOwnFactor(user, state);
  if (state && state.twoStepEnabled !== hasFactor) {
    // It went away at the auth server, not through this app: the person is told.
    const sync = hasFactor ? setTwoStepMirror(user.id, true) : import("@/lib/security/two-step").then((m) => m.factorVanished(user));
    await sync.catch((err) => console.error("[security] two step mirror not updated:", err instanceof Error ? err.message : err));
  }
  const security = securityFacts(claims, state, hasFactor);
  if (!opts.allowPendingTwoStep && challengeNeeded(security)) throw new TwoStepError("two_step_required");
  await noteCurrentSession(claims, state);

  // Lazy getter: only the few routes that actually touch the admin client
  // pay for (or fail on) SUPABASE_SERVICE_ROLE_KEY resolution.
  return {
    user,
    security,
    get supabase() {
      return createAdminClient();
    },
  };
}
