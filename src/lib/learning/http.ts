import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/money/http";
import { LearningError } from "./errors";

/** Domain errors → their HTTP status; LLM availability/budget errors → 503/429/402; the rest → the shared mapper. */
export function learningErrorResponse(err: unknown, log: string): NextResponse {
  if (err instanceof LearningError) return NextResponse.json({ error: err.code, detail: err.message, ...(err.extra ?? {}) }, { status: err.status });
  if (err instanceof Error) {
    if (err.name === "LlmNotConfiguredError") return NextResponse.json({ error: "llm_unavailable", detail: err.message }, { status: 503 });
    if (err.name === "LlmBudgetExceededError") return NextResponse.json({ error: "ai_budget_exceeded", detail: err.message }, { status: 429 });
    if (err.name === "InsufficientCreditsError") return NextResponse.json({ error: "insufficient_credits", detail: err.message }, { status: 402 });
    if (err.name === "AttachmentError") {
      const status = "status" in err && typeof (err as { status?: unknown }).status === "number" ? (err as { status: number }).status : 400;
      return NextResponse.json({ error: "invalid_file", detail: err.message }, { status });
    }
  }
  return errorResponse(err, log);
}

export const NO_STORE = { "Cache-Control": "no-store, max-age=0" } as const;
