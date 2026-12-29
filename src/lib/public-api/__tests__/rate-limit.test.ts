import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ limiter: vi.fn(), entitlements: vi.fn(), enforced: true }));
vi.mock("@/lib/dsql", () => ({ query: vi.fn(async () => []), queryOne: vi.fn(async () => null) }));
vi.mock("@/lib/api-keys", () => ({ verifyApiKey: async () => ({ userId: "org1", keyId: "k1", scopes: ["mcp"] }) }));
vi.mock("@/lib/plans/entitlements", async (orig) => ({ ...(await orig<typeof import("@/lib/plans/entitlements")>()), getEntitlements: m.entitlements, plansEnforced: () => m.enforced }));
vi.mock("@/lib/request-limits", async (orig) => ({
  ...(await orig<typeof import("@/lib/request-limits")>()),
  rateLimitAsync: m.limiter,
  rateLimit: () => { throw new Error("counts in one process only"); },
}));
vi.mock("@/lib/scim/auth", async (orig) => ({
  ...(await orig<typeof import("@/lib/scim/auth")>()),
  authenticateScim: async () => ({ ok: true, ctx: { tokenId: "t1", dataId: "org1", orgId: "o", orgName: "Org" } }),
}));

import { PLAN_RATE_LIMITS, RATE_LIMIT_PER_MIN, rateLimitFor, requireApiKey, resetPlanLimits } from "@/lib/public-api/auth";
import { withScim } from "@/lib/scim/route";

const req = () => new Request("http://localhost/api/v1/x", { headers: { authorization: "Bearer kh_x" } });
const plan = (n: number | null) => m.entitlements.mockResolvedValue({ limits: { api_rate_limit_per_min: n } });
const key = { keyId: "k1", dataId: "org1" };
const fallback = { bucket: "api:v1:k1", limit: RATE_LIMIT_PER_MIN };

beforeEach(() => {
  m.limiter.mockReset().mockResolvedValue({ allowed: true, remaining: 5, resetAt: Date.now() + 1000 });
  m.entitlements.mockReset();
  m.enforced = true;
  resetPlanLimits();
});

describe("API and SCIM rate limits", () => {
  it("count in the shared store", async () => {
    await requireApiKey(req(), null);
    expect(m.limiter).toHaveBeenCalledWith("api:v1:k1", 600, 60_000);
    m.limiter.mockResolvedValue({ allowed: false, remaining: 0, resetAt: Date.now() + 1000 });
    await expect(requireApiKey(req(), null)).rejects.toMatchObject({ status: 429, message: expect.stringContaining("600") });
    const res = await withScim(req(), async () => { throw new Error("not reached"); });
    expect(m.limiter).toHaveBeenLastCalledWith("scim:t1", 600, 60_000);
    expect(res.status).toBe(429);
  });

  it("plan limits stay off until the owner decides", async () => {
    expect(PLAN_RATE_LIMITS).toBe(false);
    plan(30);
    expect(await rateLimitFor(key)).toEqual(fallback);
    expect(m.entitlements).not.toHaveBeenCalled();
  });

  it("switched on, the plan's limit is shared by all keys of a workspace and remembered for a while", async () => {
    plan(1200);
    expect(await rateLimitFor(key, true)).toEqual({ bucket: "api:v1:org:org1", limit: 1200 });
    expect(await rateLimitFor({ ...key, keyId: "k2" }, true)).toEqual({ bucket: "api:v1:org:org1", limit: 1200 });
    expect(m.entitlements).toHaveBeenCalledTimes(1);
  });

  it("falls back to 600 a key without a plan limit, when it cannot be read, or when plans are not enforced", async () => {
    plan(null);
    expect(await rateLimitFor(key, true)).toEqual(fallback);
    resetPlanLimits();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    m.entitlements.mockRejectedValue(new Error("down"));
    expect(await rateLimitFor(key, true)).toEqual(fallback);
    log.mockRestore();
    resetPlanLimits();
    m.enforced = false;
    plan(30);
    expect(await rateLimitFor(key, true)).toEqual(fallback);
  });
});
