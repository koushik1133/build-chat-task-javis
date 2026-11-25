import { NextResponse, type NextRequest } from "next/server";
import { ContractError } from "@/lib/contracts/store";
import { DocumentError } from "@/lib/documents/templates";
import { errorResponse } from "@/lib/money/http";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import { PropertyError } from "./errors";

export const NO_STORE = { "Cache-Control": "no-store, max-age=0" } as const;

/** Domain errors → their status; everything else falls through to the billing mapper (401/403/404/400/500). */
export function propertyErrorResponse(err: unknown, log: string): NextResponse {
  if (err instanceof PropertyError) return NextResponse.json({ error: err.code, detail: err.message, ...err.detail }, { status: err.status, headers: NO_STORE });
  if (err instanceof ContractError) return NextResponse.json({ error: err.code, detail: err.message }, { status: err.status, headers: NO_STORE });
  if (err instanceof DocumentError) return NextResponse.json({ error: "document_error", detail: err.message }, { status: err.status, headers: NO_STORE });
  return errorResponse(err, log);
}

/** Per-IP limiter for anonymous property routes; a 429 response or null. */
export async function propertyRateLimit(req: NextRequest, bucket: string, limit = 60, windowMs = 60_000): Promise<NextResponse | null> {
  const { allowed } = await rateLimitAsync(`prop:${bucket}:${clientIp(req)}`, limit, windowMs);
  return allowed ? null : NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { ...NO_STORE, "Retry-After": "60" } });
}
