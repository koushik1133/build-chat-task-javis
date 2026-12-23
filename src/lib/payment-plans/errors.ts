import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/money/http";

/** A rule the caller broke; `code` is stable for clients, `message` is safe to show. */
export class PayFlexError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 400, public readonly extra?: Record<string, unknown>) {
    super(message);
    this.name = "PayFlexError";
  }
}

export function payFlexError(err: unknown, log: string): NextResponse {
  if (err instanceof PayFlexError) return NextResponse.json({ error: err.code, detail: err.message, ...err.extra }, { status: err.status });
  return errorResponse(err, log);
}

/** 23505 (unique violation), also when the driver error is wrapped. */
export function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; cause?: { code?: unknown } };
  return String(e.code ?? "") === "23505" || String(e.cause?.code ?? "") === "23505";
}
