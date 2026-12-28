/**
 * Claims of a Supabase access token. Pure and edge-safe (used by the middleware).
 *
 * Decoding is NOT verification: only decode a token the auth server has already accepted
 * in the same request (`auth.getUser()` in the middleware or in `requireUser()`).
 */
export interface SessionClaims {
  userId: string;
  email: string | null;
  sessionId: string | null;
  aal: "aal1" | "aal2";
  /** When the session began (earliest `amr` entry), epoch ms. */
  signedInAt: number | null;
  /** When the person last proved who they are with the first factor, epoch ms. A second factor is never counted here. */
  lastAuthAt: number | null;
  viaSso: boolean;
}

function b64urlToText(s: string): string {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=");
  const bin = atob(b64);
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export function decodeSessionClaims(token: string | null | undefined): SessionClaims | null {
  if (!token || token.length > 16_384) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  let p: Record<string, unknown>;
  try {
    const v = JSON.parse(b64urlToText(parts[1])) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    p = v as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof p.sub !== "string" || !p.sub) return null;
  const amr = Array.isArray(p.amr) ? p.amr : [];
  let lastAuthAt: number | null = null;
  let signedInAt: number | null = null;
  let viaSso = false;
  for (const raw of amr) {
    const method = typeof raw === "string" ? raw : raw && typeof raw === "object" ? String((raw as { method?: unknown }).method ?? "") : "";
    const ts = raw && typeof raw === "object" ? Number((raw as { timestamp?: unknown }).timestamp) : NaN;
    if (method.startsWith("sso")) viaSso = true;
    // A refreshed token is not a fresh proof of identity.
    if (method === "token_refresh" || !Number.isFinite(ts)) continue;
    const ms = ts * 1000;
    if (signedInAt === null || ms < signedInAt) signedInAt = ms;
    // Anyone holding the session can add and use a factor of their own, so it proves nothing about the first factor.
    if (method === "totp" || method.startsWith("mfa/")) continue;
    if (lastAuthAt === null || ms > lastAuthAt) lastAuthAt = ms;
  }
  return {
    userId: p.sub,
    email: typeof p.email === "string" && p.email ? p.email : null,
    sessionId: typeof p.session_id === "string" && p.session_id ? p.session_id : null,
    aal: p.aal === "aal2" ? "aal2" : "aal1",
    signedInAt,
    lastAuthAt,
    viaSso,
  };
}

/** Ids of the verified factors of an authoritative (`auth.getUser()`) user object. */
export function verifiedFactorIds(user: { factors?: unknown } | null | undefined): string[] {
  const f = user?.factors;
  return Array.isArray(f) ? f.filter((x) => x && typeof x === "object" && (x as { status?: unknown }).status === "verified").map((x) => String((x as { id?: unknown }).id ?? "")) : [];
}

/** Verified factors of an authoritative (`auth.getUser()`) user object. */
export function verifiedFactorCount(user: { factors?: unknown } | null | undefined): number {
  const f = user?.factors;
  return Array.isArray(f) ? f.filter((x) => x && typeof x === "object" && (x as { status?: unknown }).status === "verified").length : 0;
}
