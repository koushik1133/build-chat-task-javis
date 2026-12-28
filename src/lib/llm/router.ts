import OpenAI from "openai";
import type { LlmTurnResult, RouterMessage, ToolSpec } from "@/lib/agents/types";
import { toOpenAiTools, fromOpenAiToolName, toOpenAiToolName } from "@/lib/agents/registry";
import { availableProviders, currentModel, LlmNotConfiguredError, type ProviderId } from "@/lib/llm/providers";

export { availableProviders, describeProviders } from "@/lib/llm/providers";
export type { ProviderDef, ProviderId, ProviderInfo } from "@/lib/llm/providers";

/**
 * Provider-aware LLM router with tool calling and failover.
 *
 * Providers are tried in order; a network error, 5xx, timeout, or 429 that
 * survives a short backoff moves to the next provider. Which provider actually
 * served the request is returned so usage can be attributed and metered.
 *
 * `src/lib/llm.ts` is the simple facade for plain completions and is built on
 * top of this module; the agent loop and copilots use it directly.
 */

export interface CompleteWithToolsOptions {
  tools?: ToolSpec[];
  /** Force a specific provider/model (e.g. from an agent's `model` column or allowlist). */
  model?: string | null;
  allowlist?: string[] | null;
  maxTokens?: number;
  /** "fast" hints that a cheaper model is fine (titles, summaries). */
  tier?: "fast" | "default";
  temperature?: number;
  timeoutMs?: number;
}

/** Cheaper per-provider models for `tier: "fast"`. */
const FAST_MODELS: Partial<Record<string, string>> = { groq: "openai/gpt-oss-20b", gemini: "gemini-3.5-flash-lite" };

/** Room for the thinking these models do before answering: it counts against the output limit, and an answer cut off there comes back empty. */
const THINKING_TOKENS = 2048;

/** True for a model that thinks before it answers. */
function thinks(model: string): boolean {
  return /gpt-oss|^gemini-(?:[3-9]|helium)/.test(model);
}

/** The settings that differ by model: the output limit, and how much to think. */
export function modelParams(model: string, maxTokens?: number) {
  if (!thinks(model)) return maxTokens ? { max_tokens: maxTokens } : {};
  return {
    ...(maxTokens ? { max_completion_tokens: maxTokens + THINKING_TOKENS } : {}),
    reasoning_effort: "low" as const,
    ...(model.includes("gpt-oss") ? { include_reasoning: false } : {}),
  };
}

/**
 * Gemini refuses an earlier tool call that comes back without its signature; one made by another provider has none, so
 * it gets the value Google accepts instead. Other providers never see the field.
 */
export function messagesFor(provider: ProviderId, messages: RouterMessage[]): RouterMessage[] {
  return messages.map((m) => {
    if (!("tool_calls" in m)) return m;
    return {
      ...m,
      tool_calls: m.tool_calls.map(({ extra_content, ...call }, i) => {
        if (provider !== "gemini") return call;
        // Of several calls made at once only the first is signed.
        const extra = extra_content ?? (i === 0 ? { google: { thought_signature: "skip_thought_signature_validator" } } : undefined);
        return extra ? { ...call, extra_content: extra } : call;
      }),
    };
  });
}

/**
 * Tools have one spelling here ("kb.search") and another at the provider ("kb__search"). The model copies whichever it
 * reads, and Groq refuses the whole request when that is not the provider's, so instructions and earlier calls are
 * sent with the provider's spelling too.
 */
export function withProviderToolNames(messages: RouterMessage[], tools: ToolSpec[]): RouterMessage[] {
  if (tools.length === 0) return messages;
  const known = new Set(tools.map((t) => t.name));
  return messages.map((m) => {
    if ("tool_calls" in m) return { ...m, tool_calls: m.tool_calls.map((c) => ({ ...c, function: { ...c.function, name: toOpenAiToolName(c.function.name) } })) };
    if (m.role !== "system" || typeof m.content !== "string") return m;
    return { ...m, content: m.content.replace(/(?<![\w.])[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*(?!\w)/g, (word) => (known.has(word) ? toOpenAiToolName(word) : word)) };
  });
}

/** The provider refused the model's own answer because it was a malformed tool call. Asking again usually works. */
export function isBadToolCall(err: unknown): boolean {
  const e = err as { status?: number; code?: unknown; message?: unknown } | null;
  return e?.status === 400 && (e.code === "tool_use_failed" || /tool call validation failed|failed to call a function|failed to parse tool call/i.test(String(e.message ?? "")));
}

/** Network errors, timeouts, 5xx and 429 are worth retrying on another provider. */
export function isRetriableLlmError(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  if (status === 429 || (typeof status === "number" && status >= 500)) return true;
  const msg = String((err as Error)?.message ?? err).toLowerCase();
  // The provider has switched this model off, or never had it: another provider can still answer.
  if (/decommissioned|model_not_found|model .*(?:not found|does not exist|no longer)/.test(msg)) return true;
  if (/timeout|timed out|connection error|econnreset|econnrefused|fetch failed|network|aborted|terminated|socket/.test(msg)) return true;
  // The client library wraps a failed connection in its own words and keeps the system's error as the cause.
  if (/^(?:E(?:CONN|HOST|NET|PIPE|TIMEDOUT|NOTFOUND|AI_)|UND_ERR_)/.test(String((err as { code?: unknown })?.code ?? ""))) return true;
  const cause = (err as { cause?: unknown })?.cause;
  return cause != null && cause !== err && isRetriableLlmError(cause);
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Providers permitted by an allowlist of provider ids and/or model names. */
export function selectProviders(allowlist?: string[] | null) {
  let providers = availableProviders();
  if (allowlist && allowlist.length > 0) {
    const allow = new Set(allowlist.map(currentModel));
    providers = providers.filter((p) => allow.has(p.id) || allow.has(p.model));
  }
  return providers;
}

/**
 * One model turn. Returns text and/or tool calls; the caller runs the tools
 * and calls again with `tool` messages appended.
 */
export async function completeWithTools(
  messages: RouterMessage[],
  opts: CompleteWithToolsOptions = {}
): Promise<LlmTurnResult> {
  let providers = selectProviders(opts.allowlist);
  const wantsTools = Boolean(opts.tools && opts.tools.length > 0);
  if (wantsTools) providers = providers.filter((p) => p.supportsTools);
  if (providers.length === 0) throw new LlmNotConfiguredError();

  const tools = wantsTools ? toOpenAiTools(opts.tools as ToolSpec[]) : undefined;
  const sent = withProviderToolNames(messages, wantsTools ? (opts.tools as ToolSpec[]) : []);
  const timeoutMs = opts.timeoutMs ?? 25_000;
  let lastError: unknown;

  for (const [idx, p] of providers.entries()) {
    const client = new OpenAI({ apiKey: p.apiKey, baseURL: p.baseURL, timeout: timeoutMs, maxRetries: 0 });
    // An explicit model name belongs to the preferred (first) provider; failover providers use their own default.
    const model = idx === 0 && opts.model && opts.model.trim() ? currentModel(opts.model.trim()) : opts.tier === "fast" ? FAST_MODELS[p.id] ?? p.model : p.model;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await client.chat.completions.create({
          model,
          messages: messagesFor(p.id, sent) as OpenAI.Chat.ChatCompletionMessageParam[],
          ...modelParams(model, opts.maxTokens ?? 1500),
          temperature: opts.temperature ?? 0.3,
          ...(tools ? { tools, tool_choice: "auto" as const } : {}),
        });

        const choice = res.choices[0];
        return {
          content: choice?.message?.content ?? null,
          toolCalls: (choice?.message?.tool_calls ?? [])
            .filter((c) => c.type === "function")
            .map((c) => ({
              id: c.id,
              name: fromOpenAiToolName(c.function.name),
              arguments: c.function.arguments ?? "{}",
              ...("extra_content" in c && c.extra_content ? { extra: c.extra_content } : {}),
            })),
          provider: p.id,
          model,
          promptTokens: res.usage?.prompt_tokens ?? 0,
          completionTokens: res.usage?.completion_tokens ?? 0,
          finishReason: choice?.finish_reason ?? null,
        };
      } catch (err) {
        lastError = err;
        if (isBadToolCall(err)) {
          if (attempt === 0) continue;
          break; // twice in a row: let another provider try
        }
        if (!isRetriableLlmError(err)) throw err;
        // One short backoff on the same provider (rate limits are usually brief).
        if (attempt === 0 && (err as { status?: number })?.status === 429) {
          await sleep(1500);
          continue;
        }
        break; // fail over to the next provider
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error("All LLM providers failed");
}
