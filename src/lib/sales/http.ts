import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse, type Scope } from "@/lib/auth/scope";
import type { Area } from "@/lib/auth/roles";
import { rateLimitAsync } from "@/lib/request-limits";
import { errorResponse } from "@/lib/money/http";

/** Route glue for /api/sales and /api/forms: scope, rate limit, error mapping. */

const CODE: Record<number, string> = { 400: "invalid_body", 403: "forbidden", 404: "not_found", 409: "conflict", 413: "payload_too_large", 415: "invalid_file", 429: "rate_limited" };

export async function salesScope(edit: boolean, area: Area = "crm"): Promise<{ ok: true; scope: Scope } | { ok: false; res: NextResponse }> {
  let scope: Scope;
  try {
    scope = await requireScope({ area, edit });
  } catch (err) {
    return { ok: false, res: scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  }
  const rl = await rateLimitAsync(`sales:${scope.userId}:${edit ? "w" : "r"}`, edit ? 120 : 600, 60_000);
  if (!rl.allowed) return { ok: false, res: NextResponse.json({ error: "rate_limited" }, { status: 429 }) };
  return { ok: true, scope };
}

/** Extra right on top of the route's own area, e.g. making a quote from a deal. */
export function missingArea(scope: Scope, area: Area, edit: boolean): NextResponse | null {
  return scope.can(area, edit) ? null : NextResponse.json({ error: "forbidden", detail: `Your role cannot ${edit ? "edit" : "view"} ${area}.` }, { status: 403 });
}

export function salesError(err: unknown, log: string): NextResponse {
  const e = err as { name?: unknown; status?: unknown; message?: unknown; details?: Record<string, unknown> } | null;
  if (err instanceof Error && (err.name === "SalesError" || err.name === "FormError" || err.name === "AttachmentError") && typeof e?.status === "number") {
    return NextResponse.json({ error: CODE[e.status] ?? "bad_request", detail: err.message, ...(e.details ?? {}) }, { status: e.status });
  }
  return errorResponse(err, log);
}

export async function idParam(ctx: { params: Promise<{ id: string }> }): Promise<string> {
  return String((await ctx.params).id ?? "").slice(0, 100);
}
