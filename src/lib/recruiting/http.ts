import { NextResponse, type NextRequest } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { rateLimitAsync, readCappedText } from "@/lib/request-limits";
import type { z } from "zod";
import { errorCode, RecruitingError } from "./errors";

/**
 * Route glue shared by /api/recruiting and /api/people: scope, rate limit,
 * body parsing and error mapping. Recruiting uses the "team" area (managers
 * view, owners/admins edit); people routes pass `area: null` and enforce
 * participant-level visibility inside the libs.
 */

export type Scope = Awaited<ReturnType<typeof requireScope>>;

export function isAdminRole(role: string): boolean {
  return role === "owner" || role === "admin";
}

export async function hrScope(opts: { area?: "team" | null; edit: boolean; bucket?: string }): Promise<{ ok: true; scope: Scope } | { ok: false; res: NextResponse }> {
  let scope: Scope;
  try {
    scope = await requireScope(opts.area === null ? {} : { area: opts.area ?? "team", edit: opts.edit });
  } catch (err) {
    return { ok: false, res: scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  }
  const rl = await rateLimitAsync(`${opts.bucket ?? "hr"}:${scope.userId}:${opts.edit ? "w" : "r"}`, opts.edit ? 120 : 600, 60_000);
  if (!rl.allowed) {
    return { ok: false, res: NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))) } }) };
  }
  return { ok: true, scope };
}

export async function readJson<T extends z.ZodTypeAny>(req: NextRequest, schema: T, maxBytes = 64_000): Promise<{ ok: true; data: z.infer<T> } | { ok: false; res: NextResponse }> {
  const text = await readCappedText(req, maxBytes);
  if (text === null) return { ok: false, res: NextResponse.json({ error: "payload_too_large" }, { status: 413 }) };
  let json: unknown = {};
  if (text.trim()) {
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, res: NextResponse.json({ error: "invalid_json" }, { status: 400 }) };
    }
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) return { ok: false, res: NextResponse.json({ error: "invalid_body", detail: parsed.error.flatten() }, { status: 400 }) };
  return { ok: true, data: parsed.data };
}

export function hrError(err: unknown, log: string): NextResponse {
  if (err instanceof RecruitingError) {
    return NextResponse.json({ error: errorCode(err.status), detail: err.message, ...(err.details ?? {}) }, { status: err.status });
  }
  const scoped = scopeErrorResponse(err);
  if (scoped) return scoped;
  // Workforce errors (staff creation inside hire) carry their own status.
  const status = (err as { status?: unknown } | null)?.status;
  if (err instanceof Error && err.name === "WorkforceError" && typeof status === "number") {
    return NextResponse.json({ error: errorCode(status), detail: err.message }, { status });
  }
  if (err instanceof Error && (err.name === "DocumentError" || err.name === "AttachmentError") && typeof status === "number") {
    return NextResponse.json({ error: errorCode(status), detail: err.message }, { status });
  }
  console.error(`[${log}]`, err);
  return NextResponse.json({ error: "internal_error" }, { status: 500 });
}

export async function paramId(ctx: { params: Promise<{ id: string }> }): Promise<string> {
  const { id } = await ctx.params;
  return String(id ?? "").slice(0, 100);
}
