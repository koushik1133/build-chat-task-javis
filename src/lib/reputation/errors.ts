import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/money/http";

export class ReputationError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 400) {
    super(message);
    this.name = "ReputationError";
  }
}

export function reputationError(err: unknown, log: string): NextResponse {
  if (err instanceof ReputationError) return NextResponse.json({ error: err.code, detail: err.message }, { status: err.status });
  return errorResponse(err, log);
}
