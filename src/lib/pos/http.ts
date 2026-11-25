import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope, scopeErrorResponse, type Scope } from "@/lib/auth/scope";
import { clientIp, rateLimitAsync, readCappedText } from "@/lib/request-limits";
import { PinError } from "./pins";
import { PosError } from "./registers";
import type { PosActor } from "./sales";

/**
 * Shared plumbing for /api/pos/*. Working a till uses the `pos` area, so cashiers
 * (role member) can sell without billing rights. Setting tills up (registers,
 * product till settings, staff PINs) stays in `billing`. Refunds, voids and large
 * discounts additionally need a manager (see pins.ts).
 */

export const NO_STORE = { "Cache-Control": "no-store, max-age=0" } as const;

export async function posScope(edit: boolean): Promise<Scope> {
  return requireScope({ area: "pos", edit });
}

/** Till setup: registers, product till settings and staff PINs. */
export async function posSetupScope(): Promise<Scope> {
  return requireScope({ area: "billing", edit: true });
}

export function actorOf(scope: Scope, req: Request): PosActor {
  const ip = clientIp(req);
  return { userId: scope.userId, role: scope.role, ip: ip === "unknown" ? null : ip };
}

/** Per-member write limiter: a till is busy, so the ceiling is generous. */
export async function posWriteLimit(scope: Scope, bucket: string, limit = 240): Promise<NextResponse | null> {
  const r = await rateLimitAsync(`pos:${bucket}:${scope.dataId}:${scope.userId}`, limit, 60_000);
  return r.allowed ? null : NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": "60", ...NO_STORE } });
}

export async function parseBody<T extends z.ZodTypeAny>(req: NextRequest, schema: T, maxBytes = 64_000): Promise<{ ok: true; data: z.infer<T> } | { ok: false; res: NextResponse }> {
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

export async function paramId(ctx: { params: Promise<{ id: string }> }): Promise<string> {
  return (await ctx.params).id;
}

export function posError(err: unknown, log: string): NextResponse {
  const scoped = scopeErrorResponse(err);
  if (scoped) return scoped;
  if (err instanceof PosError) return NextResponse.json({ error: err.code, detail: err.message, ...err.detail }, { status: err.status, headers: NO_STORE });
  if (err instanceof PinError) {
    const status = err.code === "locked" || err.code === "rate_limited" ? 429 : err.code === "not_found" ? 404 : err.code === "no_pin" ? 400 : 403;
    const headers: Record<string, string> = { ...NO_STORE };
    if (err.retryAfterSec > 0) headers["Retry-After"] = String(err.retryAfterSec);
    return NextResponse.json({ error: err.code, detail: err.message, retry_after: err.retryAfterSec || undefined }, { status, headers });
  }
  const msg = err instanceof Error ? err.message : "error";
  if (/not found/i.test(msg)) return NextResponse.json({ error: "not_found", detail: msg }, { status: 404 });
  if (err instanceof Error && (err.name === "InsufficientStockError" || err.name === "LocationError")) return NextResponse.json({ error: "bad_request", detail: msg }, { status: 409 });
  console.error(`[${log}]`, err);
  return NextResponse.json({ error: "internal_error" }, { status: 500 });
}
