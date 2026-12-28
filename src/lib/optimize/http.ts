import { NextResponse } from "next/server";
import { LlmBudgetExceededError } from "@/lib/llm/budgets";
import { assertAiRate, LlmRateLimitedError } from "@/lib/llm/limits";
import { LlmNotConfiguredError } from "@/lib/llm/providers";
import { isInsufficientCreditsError } from "@/lib/credits/errors";
import { narrate, type NarrateKind, type Narrative } from "./index";

/**
 * Shared response shaping for /api/optimize/*: the model output is always
 * returned; the narrative is optional and degrades to a status code when the
 * LLM is not configured (503), the budget is spent or AI credits are exhausted (402),
 * or the workspace has made too many AI calls (429).
 */
export async function respondWithNarrative<K extends string, T>(
  userId: string,
  kind: NarrateKind,
  key: K,
  data: T,
  wantNarrative: boolean
): Promise<NextResponse> {
  const body: Record<string, unknown> = { [key]: data, narrative: null as Narrative | null };
  if (!wantNarrative) return NextResponse.json(body);
  try {
    await assertAiRate(userId);
    body.narrative = await narrate(userId, kind, data);
    return NextResponse.json(body);
  } catch (err) {
    if (err instanceof LlmNotConfiguredError) return NextResponse.json({ ...body, error: "llm_not_configured", detail: err.message }, { status: 503 });
    if (err instanceof LlmBudgetExceededError) return NextResponse.json({ ...body, error: "budget_exceeded", detail: err.message }, { status: 402 });
    if (err instanceof LlmRateLimitedError) return NextResponse.json({ ...body, error: "rate_limited", detail: err.message }, { status: 429 });
    if (isInsufficientCreditsError(err)) return NextResponse.json({ ...body, error: "credits_exhausted", detail: err.message, balance: err.balance }, { status: 402 });
    console.error(`[optimize/${kind}] narrate failed:`, err);
    return NextResponse.json({ ...body, error: "narrative_failed" }, { status: 502 });
  }
}

export function wantsNarrative(sp: URLSearchParams): boolean {
  const v = sp.get("narrate");
  return v === "1" || v === "true";
}

export function intParam(sp: URLSearchParams, name: string, def: number, min: number, max: number): number {
  const n = Number.parseInt(sp.get(name) ?? "", 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : def;
}
