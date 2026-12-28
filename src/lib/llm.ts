import OpenAI from "openai";
import type { BudgetView } from "@/lib/llm/budgets";
import { assertAiAllowed, assertAiRate } from "@/lib/llm/limits";
import { meteredComplete, recordUsage, type UsageFeature } from "@/lib/llm/metering";
import { isRetriableLlmError, modelParams, selectProviders } from "@/lib/llm/router";
import { LlmNotConfiguredError } from "@/lib/llm/providers";

// Simple facade for plain completions. Every call names the workspace that pays: it is held to that workspace's rate
// limit (src/lib/llm/limits.ts) and budget, and shows in its usage. Failover (Groq → Gemini on network
// errors, 5xx, timeouts and persistent 429s) lives in src/lib/llm/router.ts.
// Required env var: GROQ_API_KEY and/or GEMINI_API_KEY
// Optional: GROQ_MODEL (default: openai/gpt-oss-120b), GEMINI_MODEL

export { LlmNotConfiguredError, isLlmConfigured } from "@/lib/llm/providers";

export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

/** For a provider that does not report what a stream used: about four characters to a token. */
const roughTokens = (chars: number) => Math.ceil(chars / 4);

/** A provider that has taken the request but sends nothing at all for this long is given up on, like one that is down. */
const SILENT_MS = 25_000;

/** `chunk`, or an error once SILENT_MS pass without it. `abort` closes the connection nobody waits for any more. */
async function orSilent<T>(chunk: Promise<T>, abort: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const silent = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("The AI provider accepted the request and then went silent"));
      abort();
    }, SILENT_MS);
  });
  try {
    return await Promise.race([chunk, silent]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Streaming chat, as pieces of text. It resolves once the first piece is in hand, so a provider that cannot be reached,
 * drops the line or goes silent before then is replaced by the next one. After that a failure is thrown to the reader: starting
 * again would repeat or contradict what was already shown.
 *
 * Pass `budget` when `assertAiAllowed` has already been called for this message.
 */
export async function streamChat(
  dataId: string,
  messages: ChatMessage[],
  opts: { budget?: BudgetView } = {}
): Promise<AsyncIterable<string>> {
  const budget = opts.budget ?? (await assertAiAllowed(dataId, "chat"));
  const providers = selectProviders(budget.allowlist);
  if (providers.length === 0) throw new LlmNotConfiguredError();

  let lastError: unknown;
  for (const p of providers) {
    const openai = new OpenAI({ apiKey: p.apiKey, baseURL: p.baseURL, timeout: 25_000, maxRetries: 0 });
    let opened = false;
    try {
      const stream = await openai.chat.completions.create({
        model: p.model,
        messages,
        stream: true,
        stream_options: { include_usage: true },
        temperature: 0.4,
        ...modelParams(p.model, budget.maxTokensPerCall ?? undefined),
      });
      opened = true;

      const chunks = stream[Symbol.asyncIterator]();
      let started = false;
      let used: OpenAI.CompletionUsage | null | undefined;
      /** The next piece of text, or null at the end. */
      const next = async (): Promise<string | null> => {
        for (;;) {
          const { value, done } = started ? await chunks.next() : await orSilent(chunks.next(), () => stream.controller.abort());
          if (done) return null;
          if (value.usage) used = value.usage;
          const text = value.choices?.[0]?.delta?.content;
          if (text) {
            started = true;
            return text;
          }
        }
      };

      const first = await next();
      return (async function* () {
        let length = 0;
        try {
          for (let text = first; text !== null; text = await next()) {
            length += text.length;
            yield text;
          }
        } finally {
          // Also runs when the reader stops early: what was written so far has still been paid for.
          await chunks.return?.();
          await recordUsage(dataId, {
            feature: "chat",
            provider: p.id,
            model: p.model,
            promptTokens: used?.prompt_tokens ?? roughTokens(messages.reduce((n, m) => n + m.content.length, 0)),
            completionTokens: used?.completion_tokens ?? roughTokens(length),
          });
        }
      })();
    } catch (err) {
      lastError = err;
      // Once a stream has opened the request itself was fine, so any failure is the provider's.
      if (!opened && !isRetriableLlmError(err)) throw err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("All LLM providers failed");
}

export async function completeJson<T>(
  dataId: string,
  messages: ChatMessage[],
  schemaHint: string,
  { feature = "generate" }: { feature?: UsageFeature } = {}
): Promise<T | null> {
  await assertAiRate(dataId);
  const raw = await meteredComplete(
    dataId,
    feature,
    [
      ...messages,
      {
        role: "system",
        content: `Reply with ONLY valid JSON matching: ${schemaHint}. No prose, no code fences.`,
      },
    ],
    { temperature: 0, maxTokens: 1500 }
  );
  const cleaned = raw.trim().replace(/^```(?:json)?\s*|```\s*$/g, "");
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    return null;
  }
}

export async function complete(
  dataId: string,
  messages: ChatMessage[],
  { retries = 3, maxTokens = 1024 }: { retries?: number; maxTokens?: number } = {}
): Promise<string> {
  await assertAiRate(dataId);
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await meteredComplete(dataId, "generate", messages, { maxTokens, temperature: 0.4 });
    } catch (err: unknown) {
      const status = (err as { status?: number }).status;
      // Every provider was rate limited: back off 15s, 30s, 60s and try again.
      if (status === 429 && attempt < retries) {
        await new Promise((r) => setTimeout(r, 15_000 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
  return "";
}
