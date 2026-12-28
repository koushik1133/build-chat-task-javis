import { assertBudget, type BudgetView } from "@/lib/llm/budgets";
import { rateLimitAllAsync } from "@/lib/request-limits";

/**
 * How many AI calls one workspace may start, whatever its plan. A chat message is two calls (the answer, and picking
 * out tasks), so this is about 20 messages a minute and 1,000 a day for the whole team.
 */
export const AI_RATE_LIMITS = [
  { name: "minute", limit: 40, windowMs: 60_000 },
  { name: "hour", limit: 400, windowMs: 60 * 60_000 },
  { name: "day", limit: 2_000, windowMs: 24 * 60 * 60_000 },
];

/** `llmErrorResponse` turns this into a 429. It has no `status`, so nothing mistakes it for a busy provider and waits. */
export class LlmRateLimitedError extends Error {
  constructor(public readonly resetAt: number) {
    super("Your workspace has made a lot of AI requests in a short time. Please wait a little and try again.");
    this.name = "LlmRateLimitedError";
  }
}

/** Counts one AI call for the workspace. Throws LlmRateLimitedError once it has made too many. */
export async function assertAiRate(dataId: string): Promise<void> {
  const r = await rateLimitAllAsync(`ai:${dataId}`, AI_RATE_LIMITS);
  if (!r.allowed) throw new LlmRateLimitedError(r.resetAt);
}

/** The rate limit, then the budget: everything to check before a call that is not made through `meteredComplete`. */
export async function assertAiAllowed(dataId: string, feature: string): Promise<BudgetView> {
  await assertAiRate(dataId);
  return assertBudget(dataId, feature);
}
