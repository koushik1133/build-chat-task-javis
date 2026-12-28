import { NextResponse, type NextRequest } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { staffIdForUser } from "@/lib/people/access";
import { rateLimitAsync } from "@/lib/request-limits";
import { workforceError, type Scope } from "@/lib/workforce/http";
import { WorkforceError } from "@/lib/workforce/staff";

/** Route glue for a signed-in person acting on their own time: any role, but only their own staff profile. */
export async function ownClockScope(req: NextRequest, write: boolean): Promise<{ ok: true; scope: Scope; staffId: string | null } | { ok: false; res: NextResponse }> {
  void req;
  let scope: Scope;
  try {
    scope = await requireScope({});
  } catch (err) {
    return { ok: false, res: scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  }
  const rl = await rateLimitAsync(`clock:self:${scope.userId}:${write ? "w" : "r"}`, write ? 60 : 300, 60_000);
  if (!rl.allowed) return { ok: false, res: NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": "60" } }) };
  return { ok: true, scope, staffId: await staffIdForUser(scope.dataId, scope.userId) };
}

/** Pay data and settings are for owners and admins. */
export function ownerAdminOnly(scope: Scope): NextResponse | null {
  return scope.role === "owner" || scope.role === "admin" ? null : NextResponse.json({ error: "forbidden", detail: "Only an owner or admin can do this" }, { status: 403 });
}

const CODES: Record<string, string> = { "Already clocked in.": "already_in", "Not clocked in.": "not_in", "Already on a break.": "already_on_break", "Not on a break.": "not_on_break" };

/** Public and self-service errors carry a stable code the client translates. */
export function clockError(err: unknown, log: string): NextResponse {
  if (err instanceof WorkforceError) {
    const own = err.details && typeof err.details === "object" ? (err.details as { code?: unknown }).code : undefined;
    const code = typeof own === "string" ? own : CODES[err.message] ?? (err.name === "ClockPinError" ? (err.status === 429 ? "rate_limited" : "wrong_pin") : err.status === 404 ? "not_found" : err.status === 409 ? "conflict" : err.status === 429 ? "rate_limited" : "bad_request");
    return NextResponse.json({ error: code, detail: err.message }, { status: err.status, headers: { "Cache-Control": "no-store" } });
  }
  return workforceError(err, log);
}
