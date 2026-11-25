import { NextResponse, type NextRequest } from "next/server";
import { requireScope, scopeErrorResponse, type Scope } from "@/lib/auth/scope";
import { rateLimitAsync } from "@/lib/request-limits";
import { SpendError } from "./errors";
import { staffForUser } from "./people";
import type { Viewer } from "./store";

/**
 * Route glue for /api/spend. Everyone with billing *view* (members included)
 * can file their own claims; approving needs to be the routed approver (or
 * owner/admin); finance actions (policy, payouts, card matching) need billing *edit*.
 * Viewers (read-only role) cannot create or change anything.
 */

export interface SpendCtx {
  scope: Scope;
  viewer: Viewer;
  staffName: string | null;
}

export async function spendContext(req: NextRequest, opts: { write?: boolean; finance?: boolean } = {}): Promise<{ ok: true; ctx: SpendCtx } | { ok: false; res: NextResponse }> {
  let scope: Scope;
  try {
    scope = await requireScope({ area: "billing", edit: Boolean(opts.finance) });
  } catch (err) {
    return { ok: false, res: scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  }
  if (opts.write && scope.role === "viewer") return { ok: false, res: NextResponse.json({ error: "forbidden", detail: "Viewers cannot file or change expense claims." }, { status: 403 }) };
  const rl = await rateLimitAsync(`spend:${scope.userId}:${opts.write || opts.finance ? "w" : "r"}`, opts.write || opts.finance ? 120 : 600, 60_000);
  if (!rl.allowed) return { ok: false, res: NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))) } }) };
  void req;
  const staff = await staffForUser(scope.dataId, scope.orgId, scope.userId).catch(() => null);
  return {
    ok: true,
    ctx: { scope, viewer: { userId: scope.userId, role: scope.role, canEditBilling: scope.can("billing", true), staffId: staff?.id ?? null }, staffName: staff?.display_name ?? null },
  };
}

export function spendError(err: unknown, log: string): NextResponse {
  if (err instanceof SpendError) {
    const code = err.status === 404 ? "not_found" : err.status === 409 ? "conflict" : err.status === 403 ? "forbidden" : err.status === 413 ? "payload_too_large" : err.status === 415 ? "unsupported_media_type" : "bad_request";
    return NextResponse.json({ error: code, detail: err.message, ...(err.details ?? {}) }, { status: err.status });
  }
  const scoped = scopeErrorResponse(err);
  if (scoped) return scoped;
  console.error(`[${log}]`, err);
  return NextResponse.json({ error: "internal_error" }, { status: 500 });
}

export async function idParam(ctx: { params: Promise<Record<string, string>> }, key = "id"): Promise<string> {
  const p = await ctx.params;
  return String(p[key] ?? "").slice(0, 100);
}
