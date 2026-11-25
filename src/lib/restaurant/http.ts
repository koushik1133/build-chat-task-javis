import { NextResponse, type NextRequest } from "next/server";
import { NO_STORE, posError, posScope, posSetupScope, posWriteLimit } from "@/lib/pos/http";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import type { Scope } from "@/lib/auth/scope";
import { resolveOrgBySlug } from "@/lib/memberships/plans";
import { publicErrorCode } from "./public-errors";

/** Shared plumbing: floor work uses the `pos` area, menu and floor setup `billing` (like the till). */
export { NO_STORE };
export { parseBody, actorOf } from "@/lib/pos/http";

type Ctx<P extends Record<string, string>> = { params: Promise<P> };

export function ok(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/** Wrap a staff route: scope, write limiter, error mapping. */
export function staffRoute<P extends Record<string, string> = Record<string, string>>(name: string, access: "view" | "floor" | "setup", fn: (req: NextRequest, scope: Scope, params: P) => Promise<NextResponse>) {
  return async (req: NextRequest, ctx: Ctx<P>): Promise<NextResponse> => {
    try {
      const scope = access === "setup" ? await posSetupScope() : await posScope(access === "floor");
      if (access !== "view") {
        const limited = await posWriteLimit(scope, "restaurant", 300);
        if (limited) return limited;
      }
      return await fn(req, scope, (await ctx?.params) ?? ({} as P));
    } catch (err) {
      return posError(err, `restaurant.${name}`);
    }
  };
}

/** Wrap an anonymous route: per address limiter first, then the workspace behind the slug. English detail never leaves as the only message: `error` is a stable code. */
export function publicOrgRoute<P extends { org: string }>(name: string, limit: number, fn: (req: NextRequest, org: { dataId: string; slug: string }, params: P) => Promise<NextResponse>) {
  return async (req: NextRequest, ctx: Ctx<P>): Promise<NextResponse> => {
    try {
      const { allowed } = await rateLimitAsync(`dine:${name}:${clientIp(req)}`, limit, 60_000);
      if (!allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { ...NO_STORE, "Retry-After": "60" } });
      const params = await ctx.params;
      const org = await resolveOrgBySlug(params.org);
      if (!org) return ok({ error: "not_found" }, 404);
      return await fn(req, { dataId: org.dataId, slug: params.org.toLowerCase() }, params);
    } catch (err) {
      return publicErrorCode(err) ?? posError(err, `dine.${name}`);
    }
  };
}
