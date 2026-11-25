import { NextResponse, type NextRequest } from "next/server";
import { requireScope, scopeErrorResponse, type Scope } from "@/lib/auth/scope";
import type { Area } from "@/lib/auth/roles";
import { rateLimitAsync } from "@/lib/request-limits";
import { financeErrorResponse } from "@/lib/finance/http";
import { isMfgError, type MfgErrorCode } from "./errors";
import { isBomCycle } from "./pure";

/**
 * Shared guard + error mapping for /api/manufacturing and /api/assets.
 * Planning data (BOMs, orders, costs, assets) sits in the `billing` area like
 * the rest of inventory; shop-floor logging uses `production` so crew members
 * (who only view billing) can record their own operations.
 */
export async function mfgGuard(
  _req: NextRequest,
  opts: { edit: boolean; bucket: string; limit?: number; area?: Extract<Area, "billing" | "production"> }
): Promise<{ ok: true; scope: Scope } | { ok: false; res: NextResponse }> {
  let scope: Scope;
  try {
    scope = await requireScope({ area: opts.area ?? "billing", edit: opts.edit });
  } catch (err) {
    return { ok: false, res: scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  }
  const rl = await rateLimitAsync(`mfg:${opts.bucket}:${scope.dataId}:${scope.userId}`, opts.limit ?? (opts.edit ? 90 : 240), 60_000);
  if (!rl.allowed) return { ok: false, res: NextResponse.json({ error: "rate_limited" }, { status: 429 }) };
  return { ok: true, scope };
}

const STATUS: Record<MfgErrorCode, number> = { not_found: 404, bad_state: 409, conflict: 409, shortage: 409, bom_cycle: 422, no_bom: 422, invalid: 400 };

export function mfgErrorResponse(err: unknown, log: string): NextResponse {
  if (isMfgError(err)) return NextResponse.json({ error: err.code, detail: err.message, ...(err.details ?? {}) }, { status: STATUS[err.code] ?? 400 });
  if (isBomCycle(err)) return NextResponse.json({ error: "bom_cycle", detail: err.message, path: err.path }, { status: 422 });
  return financeErrorResponse(err, log);
}
