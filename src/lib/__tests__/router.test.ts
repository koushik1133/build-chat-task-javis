import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
vi.mock("openai", () => ({
  default: class OpenAI {
    chat = { completions: { create: (...args: unknown[]) => create(...args) } };
  },
}));

vi.mock("@/lib/agents/registry", () => ({
  toOpenAiTools: () => [],
  fromOpenAiToolName: (n: string) => n.replace("__", "."),
}));

import { availableProviders, completeWithTools } from "@/lib/llm/router";
import { LlmNotConfiguredError } from "@/lib/llm/providers";

function httpError(status: number, message = `HTTP ${status}`) {
  const e = new Error(message) as Error & { status: number };
  e.status = status;
  return e;
}

const ok = (content: string) => ({
  choices: [{ message: { content, tool_calls: [] }, finish_reason: "stop" }],
  usage: { prompt_tokens: 10, completion_tokens: 5 },
});

describe("completeWithTools", () => {
  const env = { ...process.env };
  beforeEach(() => {
    create.mockReset();
    process.env.GROQ_API_KEY = "groq-key";
    process.env.GEMINI_API_KEY = "gemini-key";
    delete process.env.GROQ_MODEL;
    delete process.env.GEMINI_MODEL;
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it("lists providers in failover order", () => {
    expect(availableProviders().map((p) => p.id)).toEqual(["groq", "gemini"]);
    delete process.env.GROQ_API_KEY;
    expect(availableProviders().map((p) => p.id)).toEqual(["gemini"]);
  });

  it("throws LlmNotConfiguredError when no provider is configured", async () => {
    delete process.env.GROQ_API_KEY;
    delete process.env.GEMINI_API_KEY;
    await expect(completeWithTools([{ role: "user", content: "hi" }])).rejects.toBeInstanceOf(LlmNotConfiguredError);
    expect(create).not.toHaveBeenCalled();
  });

  it("fails over to the second provider when the first returns 503", async () => {
    create.mockRejectedValueOnce(httpError(503)).mockResolvedValueOnce(ok("from gemini"));
    const res = await completeWithTools([{ role: "user", content: "hi" }]);
    expect(res.content).toBe("from gemini");
    expect(res.provider).toBe("gemini");
    expect(res.model).toBe("gemini-3.8-flash");
    expect(res.promptTokens).toBe(10);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("fails over on network errors", async () => {
    create.mockRejectedValueOnce(new Error("fetch failed")).mockResolvedValueOnce(ok("ok"));
    const res = await completeWithTools([{ role: "user", content: "hi" }]);
    expect(res.provider).toBe("gemini");
  });

  it("propagates non-retriable errors without failing over", async () => {
    create.mockRejectedValueOnce(httpError(400, "bad request"));
    await expect(completeWithTools([{ role: "user", content: "hi" }])).rejects.toThrow("bad request");
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("rethrows the last error when every provider fails", async () => {
    create.mockRejectedValueOnce(httpError(500)).mockRejectedValueOnce(httpError(502, "gemini down"));
    await expect(completeWithTools([{ role: "user", content: "hi" }])).rejects.toThrow("gemini down");
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("honours the allowlist", async () => {
    create.mockResolvedValueOnce(ok("ok"));
    const res = await completeWithTools([{ role: "user", content: "hi" }], { allowlist: ["gemini"] });
    expect(res.provider).toBe("gemini");
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("uses a forced model name", async () => {
    create.mockResolvedValueOnce(ok("ok"));
    const res = await completeWithTools([{ role: "user", content: "hi" }], { model: "qwen/qwen3.8-27b" });
    expect(res.model).toBe("qwen/qwen3.8-27b");
    expect(create.mock.calls[0][0]).toMatchObject({ model: "qwen/qwen3.8-27b", max_tokens: 1500 });
  });

  it("swaps a switched-off model for its replacement, wherever it is named", async () => {
    create.mockResolvedValue(ok("ok"));
    process.env.GROQ_MODEL = "llama-3.3-70b-versatile";
    expect((await completeWithTools([{ role: "user", content: "hi" }])).model).toBe("openai/gpt-oss-120b");
    expect((await completeWithTools([{ role: "user", content: "hi" }], { model: "llama-3.1-8b-instant" })).model).toBe("openai/gpt-oss-20b");
    expect((await completeWithTools([{ role: "user", content: "hi" }], { allowlist: ["llama-3.3-70b-versatile"] })).provider).toBe("groq");
  });

  it("tries the next provider when a model has been switched off", async () => {
    create.mockRejectedValueOnce(httpError(400, "The model `x` has been decommissioned and is no longer supported")).mockResolvedValueOnce(ok("ok"));
    expect((await completeWithTools([{ role: "user", content: "hi" }])).provider).toBe("gemini");
  });

  it("leaves room to think on top of the answer", async () => {
    create.mockResolvedValueOnce(ok("ok"));
    await completeWithTools([{ role: "user", content: "hi" }], { maxTokens: 200 });
    const sent = create.mock.calls[0][0];
    expect(sent).toMatchObject({ max_completion_tokens: 2248, reasoning_effort: "low", include_reasoning: false });
    expect(sent).not.toHaveProperty("max_tokens");
  });

  it("returns Gemini's signature with the call it came on, and shows it to nobody else", async () => {
    const call = { id: "c1", type: "function" as const, function: { name: "a", arguments: "{}" } };
    const signed = { google: { thought_signature: "sig" } };
    const history = [{ role: "user" as const, content: "hi" }, { role: "assistant" as const, content: null, tool_calls: [{ ...call, extra_content: signed }, call] }, { role: "assistant" as const, content: null, tool_calls: [call] }];
    create.mockRejectedValueOnce(httpError(503)).mockResolvedValueOnce({ choices: [{ message: { content: null, tool_calls: [{ ...call, extra_content: signed }] } }] });
    const res = await completeWithTools(history);
    expect(JSON.stringify(create.mock.calls[0][0].messages)).not.toContain("extra_content");
    const sent = create.mock.calls[1][0].messages;
    expect(sent[1].tool_calls).toEqual([{ ...call, extra_content: signed }, call]);
    expect(sent[2].tool_calls[0].extra_content.google.thought_signature).toBe("skip_thought_signature_validator");
    expect(res.toolCalls[0].extra).toEqual(signed);
  });
});
