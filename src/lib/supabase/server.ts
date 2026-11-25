import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { cookies, headers } from "next/headers";
import { decodeSessionClaims, verifiedFactorCount, type SessionClaims } from "@/lib/security/claims";
import { DEVICE_COOKIE, noteSession } from "@/lib/security/devices";
import { loadSessionState, setTwoStepMirror, type SessionState } from "@/lib/security/session-state";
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

function securityFacts(claims: SessionClaims | null, state: SessionState | null, hasFactor: boolean): SessionSecurity {
  return {
    hasFactor,
    aal: claims?.aal ?? "aal1",
    viaSso: claims?.viaSso ?? false,
    recoveryUntil: state?.recoveryUntil ?? null,
    sessionId: claims?.sessionId ?? null,
    lastAuthAt: claims?.lastAuthAt ?? null,
    lastSecondFactorAt: claims?.lastSecondFactorAt ?? null,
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

/** Why `getServerSession()` would return null. */
export type SessionGate = "ok" | "signed_out" | "revoked" | "challenge";

async function readSession() {
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return { gate: "signed_out" as const, session: null, security: null };
  // `session.user` is plain cookie JSON that the browser can edit. The access token is what the middleware verified,
  // so the identity always comes from its claims, and a cookie that disagrees with its own token is refused.
  const claims = decodeSessionClaims(session.access_token);
  if (!claims || claims.userId !== session.user?.id) return { gate: "signed_out" as const, session: null, security: null };
  const state = await loadSessionState(claims.userId, claims.sessionId);
  if (state?.revoked) return { gate: "revoked" as const, session: null, security: null };
  const security = securityFacts(claims, state, state?.twoStepEnabled ?? false);
  if (challengeNeeded(security)) return { gate: "challenge" as const, session: null, security };
  await noteCurrentSession(claims, state);
  return { gate: "ok" as const, session: { ...session, user: { ...session.user, id: claims.userId, email: claims.email ?? undefined } }, security };
}

/**
 * Read the current session from the cookie store.
 * Does NOT call the auth server (the middleware already did) — safe for Server Components and layouts.
 * Returns null if not logged in, signed out remotely, or still owing the second step.
 */
export async function getServerSession() {
  return (await readSession()).session;
}

/** What to do with this visitor on a page: continue, sign in, sign in again, or finish two step sign in. */
export async function getSessionGate(): Promise<SessionGate> {
  return (await readSession()).gate;
}

/** Second-factor facts of the current session; null when there is none. */
export async function getSessionSecurity(): Promise<(SessionSecurity & { userId: string }) | null> {
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession();
  const claims = decodeSessionClaims(session?.access_token);
  if (!claims) return null;
  const state = await loadSessionState(claims.userId, claims.sessionId);
  return { ...securityFacts(claims, state, state?.twoStepEnabled ?? false), userId: claims.userId };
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
  if (state?.revoked) throw new Error("UNAUTHORIZED");

  const hasFactor = verifiedFactorCount(user) > 0;
  if (state && state.twoStepEnabled !== hasFactor) {
    await setTwoStepMirror(user.id, hasFactor).catch((err) => console.error("[security] two step mirror not updated:", err instanceof Error ? err.message : err));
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
