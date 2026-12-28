import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RouterMessage, ToolSpec } from "@/lib/agents/types";

/** One spelling of a tool's name reaches the provider, and a malformed call by the model does not end the run. */
const create = vi.hoisted(() => vi.fn());
vi.mock("openai", () => ({ default: class { chat = { completions: { create } }; } }));
vi.mock("@/lib/llm/providers", () => ({
  availableProviders: () => [
    { id: "groq", model: "openai/gpt-oss-120b", apiKey: "k", baseURL: "http://x", supportsTools: true },
    { id: "gemini", model: "gemini-3.5-flash", apiKey: "k", baseURL: "http://y", supportsTools: true },
  ],
  currentModel: (m: string) => m,
  describeProviders: () => [],
  LlmNotConfiguredError: class extends Error {},
}));

import { completeWithTools, isBadToolCall, withProviderToolNames } from "@/lib/llm/router";

const tool = (name: string) => ({ name, description: "d", parameters: { type: "object", properties: {} } }) as unknown as ToolSpec;
const tools = [tool("kb.search"), tool("chat.send")];
const answer = { choices: [{ message: { content: null, tool_calls: [{ id: "1", type: "function", function: { name: "kb__search", arguments: "{}" } }] }, finish_reason: "tool_calls" }] };
const refused = () => Object.assign(new Error("400 Tool call validation failed: tool call validation failed: attempted to call tool 'kb.search' which was not in request.tools"), { status: 400 });
const ask: RouterMessage[] = [{ role: "system", content: "- kb.search (read): look" }, { role: "user", content: "use kb.search" }];

beforeEach(() => {
  create.mockReset();
});

describe("withProviderToolNames", () => {
  it("spells tools as the provider does in instructions and earlier calls, and leaves other words alone", () => {
    const out = withProviderToolNames(
      [
        { role: "system", content: "- kb.search (read)\nThen chat.send. Not my.kb.search, chat.sender, kb.other or example.com." },
        { role: "user", content: "kb.search" },
        { role: "assistant", content: null, tool_calls: [{ id: "1", type: "function", function: { name: "kb.search", arguments: "{}" } }] },
      ],
      tools
    );
    expect(out[0].content).toBe("- kb__search (read)\nThen chat__send. Not my.kb.search, chat.sender, kb.other or example.com.");
    expect(out[1].content).toBe("kb.search");
    expect(out[2]).toMatchObject({ tool_calls: [{ function: { name: "kb__search" } }] });
  });
});

describe("completeWithTools", () => {
  it("sends one spelling and gives back the app's", async () => {
    create.mockResolvedValueOnce(answer);
    const r = await completeWithTools(ask, { tools });
    expect(create.mock.calls[0][0].messages[0].content).toBe("- kb__search (read): look");
    expect(create.mock.calls[0][0].tools[0].function.name).toBe("kb__search");
    expect(r.toolCalls[0].name).toBe("kb.search");
  });
  it("asks again after a malformed call, then tries the next provider", async () => {
    create.mockRejectedValueOnce(refused()).mockResolvedValueOnce(answer);
    expect((await completeWithTools(ask, { tools })).provider).toBe("groq");
    create.mockReset().mockRejectedValueOnce(refused()).mockRejectedValueOnce(refused()).mockResolvedValueOnce(answer);
    expect((await completeWithTools(ask, { tools })).provider).toBe("gemini");
    expect(create).toHaveBeenCalledTimes(3);
  });
  it("gives up when every provider refuses, and at once for other bad requests", async () => {
    create.mockRejectedValue(refused());
    await expect(completeWithTools(ask, { tools })).rejects.toThrow("Tool call validation failed");
    expect(create).toHaveBeenCalledTimes(4);
    create.mockReset().mockRejectedValue(Object.assign(new Error("400 context too long"), { status: 400 }));
    await expect(completeWithTools(ask, { tools })).rejects.toThrow("context too long");
    expect(create).toHaveBeenCalledTimes(1);
    expect(isBadToolCall(null)).toBe(false);
  });
});
