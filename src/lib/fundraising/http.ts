import { NextResponse } from "next/server";
import { AmountScaleError } from "@/lib/money/legacy-scale";
import { errorResponse } from "@/lib/money/http";

/** Domain error with a stable code and HTTP status. */
export class FundError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 400) {
    super(message);
    this.name = "FundError";
  }
}

/** FundError → its status; everything else falls through to the shared billing mapper (scope 401/403, 404, 400, 500). */
export function fundErrorResponse(err: unknown, log: string): NextResponse {
  if (err instanceof FundError) return NextResponse.json({ error: err.code, detail: err.message }, { status: err.status });
  if (err instanceof AmountScaleError) return NextResponse.json({ error: err.code, detail: err.message }, { status: err.status });
  return errorResponse(err, log);
}

export const NO_STORE = { "Cache-Control": "no-store, max-age=0" } as const;
