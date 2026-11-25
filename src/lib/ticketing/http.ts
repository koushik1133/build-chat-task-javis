import { NextResponse, type NextRequest } from "next/server";
import { errorResponse } from "@/lib/money/http";
import { rateLimitAsync, clientIp } from "@/lib/request-limits";
import { TicketingError } from "./store";

/** Shared plumbing for the ticketing routes. */

export const NO_STORE = { "Cache-Control": "no-store, max-age=0" } as const;

/** Domain errors → their status; everything else falls through to the billing mapper (401/403/404/400/500). */
export function ticketingErrorResponse(err: unknown, log: string): NextResponse {
  if (err instanceof TicketingError) return NextResponse.json({ error: err.code, detail: err.message, ...err.detail }, { status: err.status, headers: NO_STORE });
  if (err && typeof err === "object" && (err as { name?: string }).name === "DiscountApplicationError") {
    return NextResponse.json({ error: "discount_invalid", detail: (err as Error).message }, { status: 400, headers: NO_STORE });
  }
  return errorResponse(err, log);
}

/** Per-IP limiter for anonymous ticketing routes; returns a 429 response or null. */
export async function ticketingRateLimit(req: NextRequest, bucket: string, limit = 60): Promise<NextResponse | null> {
  const { allowed } = await rateLimitAsync(`tk:${bucket}:${clientIp(req)}`, limit, 60_000);
  return allowed ? null : NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { ...NO_STORE, "Retry-After": "60" } });
}
