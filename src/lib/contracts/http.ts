import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/money/http";
import { DocumentError } from "@/lib/documents/templates";
import { ContractError } from "./pure";

/** Domain errors → their HTTP status; LLM availability → 503; everything else → the shared mapper. */
export function contractErrorResponse(err: unknown, log: string): NextResponse {
  if (err instanceof ContractError) return NextResponse.json({ error: err.code, detail: err.message }, { status: err.status });
  if (err instanceof DocumentError) return NextResponse.json({ error: err.status === 404 ? "not_found" : "bad_request", detail: err.message }, { status: err.status });
  if (err instanceof Error && err.name === "LlmNotConfiguredError") return NextResponse.json({ error: "llm_unavailable", detail: err.message }, { status: 503 });
  if (err instanceof Error && (err.name === "LlmBudgetExceededError" || err.name === "InsufficientCreditsError")) return NextResponse.json({ error: "ai_budget", detail: err.message }, { status: 402 });
  return errorResponse(err, log);
}
