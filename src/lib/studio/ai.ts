/**
 * One JSON answer from a model for the smaller Studio tools (ideas, checks, résumé reading). Server only.
 * Goes through `meteredComplete`, so each call is held to the workspace's budget and credits and shows in its usage.
 */
import { meteredComplete } from "@/lib/llm/metering";
import { parseModelJson } from "@/lib/model-json";
import type { ChatMessage } from "@/lib/llm";

/** Null when the reply was not JSON. Provider, budget and credit errors are thrown to the caller. */
export async function askJson<T>(userId: string, messages: ChatMessage[], shape: string): Promise<T | null> {
  const reply = await meteredComplete(
    userId,
    "generate",
    [...messages, { role: "system", content: `Reply with ONLY valid JSON matching: ${shape}. No prose, no code fences.` }],
    { temperature: 0, maxTokens: 1500, timeoutMs: 25_000 },
  );
  return parseModelJson<T>(reply);
}
