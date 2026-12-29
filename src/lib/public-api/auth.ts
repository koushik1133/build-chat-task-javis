import { verifyApiKey } from "@/lib/api-keys";
import { getEntitlements, plansEnforced } from "@/lib/plans/entitlements";
import { rateLimitAsync } from "@/lib/request-limits";
import { ApiError } from "./envelope";
import { hasScope, type ApiScope } from "./scopes";

/**
 * API-key authentication for /api/v1.
 *
 * Keys are personal (`api_keys.user_id`), so the data scope is the owner's
 * workspace: `dataId === userId` (organizations are keyed by owner_user_id).
 */

export const RATE_LIMIT_PER_MIN = 600;
const WINDOW_MS = 60_000;

/**
 * Hold each workspace to the "API requests / minute" of its plan (src/lib/plans/catalog.ts) instead of 600 per key.
 * Off until the owner decides: it takes existing workspaces on the smallest plans from 600 a minute to 30 or 60. When
 * switching it on, also change the number on Settings > Developers and in docs/API.md. It needs PLANS_ENFORCED too.
 */
export const PLAN_RATE_LIMITS = false;

const PLAN_LIMIT_TTL_MS = 60_000;
const planLimits = new Map<string, { limit: number | null; until: number }>();

/** The plan's requests a minute, remembered for a minute per workspace. Null when plans are not enforced, set no limit or cannot be read. */
async function planLimitPerMin(dataId: string): Promise<number | null> {
  if (!plansEnforced()) return null;
  const now = Date.now();
  const known = planLimits.get(dataId);
  if (known && known.until > now) return known.limit;
  const limit = await getEntitlements(dataId).then((e) => e.limits.api_rate_limit_per_min, (err) => {
    console.error("[api] plan lookup failed; using the default rate limit:", err);
    return null;
  });
  if (planLimits.size > 5_000) planLimits.clear();
  planLimits.set(dataId, { limit, until: now + PLAN_LIMIT_TTL_MS });
  return limit;
}

/** What to count a call against. A plan sells its limit per workspace, so all its keys share one count; the default is per key. */
export async function rateLimitFor(key: { keyId: string; dataId: string }, usePlan: boolean = PLAN_RATE_LIMITS): Promise<{ bucket: string; limit: number }> {
  const planned = usePlan ? await planLimitPerMin(key.dataId) : null;
  return planned ? { bucket: `api:v1:org:${key.dataId}`, limit: planned } : { bucket: `api:v1:${key.keyId}`, limit: RATE_LIMIT_PER_MIN };
}

/** Test hook: forget remembered plan limits. */
export function resetPlanLimits(): void {
  planLimits.clear();
}

export interface ApiPrincipal {
  userId: string;
  /** Org data key; every query must filter by this. */
  dataId: string;
  keyId: string;
  scopes: string[];
  rate: { limit: number; remaining: number; resetAt: number };
}

export function rateLimitHeaders(rate: ApiPrincipal["rate"]): Record<string, string> {
  return {
    "X-RateLimit-Limit": String(rate.limit),
    "X-RateLimit-Remaining": String(Math.max(0, rate.remaining)),
    "X-RateLimit-Reset": String(Math.ceil(rate.resetAt / 1000)),
  };
}

export function bearerToken(req: Request): string | null {
  const header = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : null;
}

/**
 * Resolve and authorise the caller. Throws ApiError 401/403/429; the 429
 * carries Retry-After and the X-RateLimit-* headers.
 */
export async function requireApiKey(req: Request, scope: ApiScope | null): Promise<ApiPrincipal> {
  const token = bearerToken(req);
  if (!token) throw ApiError.unauthorized("Send `Authorization: Bearer kh_…` — create a key under Settings → API keys.");
  const verified = await verifyApiKey(token);
  if (!verified) throw ApiError.unauthorized();

  const { bucket, limit } = await rateLimitFor({ keyId: verified.keyId, dataId: verified.userId });
  const r = await rateLimitAsync(bucket, limit, WINDOW_MS);
  const rate = { limit, remaining: r.remaining, resetAt: r.resetAt };
  if (!r.allowed) {
    const retry = Math.max(1, Math.ceil((r.resetAt - Date.now()) / 1000));
    throw new ApiError(429, "rate_limited", `Rate limit of ${limit} requests per minute exceeded`, undefined, {
      "Retry-After": String(retry),
      ...rateLimitHeaders(rate),
    });
  }

  if (scope && !hasScope(verified.scopes, scope)) {
    throw new ApiError(403, "forbidden", `This API key lacks the "${scope}" scope`, { required: scope, granted: verified.scopes }, rateLimitHeaders(rate));
  }

  return { userId: verified.userId, dataId: verified.userId, keyId: verified.keyId, scopes: verified.scopes, rate };
}
