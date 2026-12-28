import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderDef } from "@/lib/llm/providers";

const db = vi.hoisted(() => ({
  query: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown[]>>(async () => []),
  queryOne: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown>>(async () => null),
}));
vi.mock("@/lib/dsql", () => db);
vi.mock("@/lib/credits/ledger", () => ({ chargeForUsage: async () => null, getBalance: async () => 1 }));
const catalogue = vi.hoisted(() => ({ list: [] as ProviderDef[] }));
vi.mock("@/lib/llm/providers", async (orig) => ({ ...(await orig<typeof import("@/lib/llm/providers")>()), availableProviders: () => catalogue.list }));

import { complete, completeJson, streamChat } from "@/lib/llm";
import { llmErrorResponse } from "@/lib/llm-response";
import { AI_RATE_LIMITS } from "@/lib/llm/limits";
import { completeWithTools } from "@/lib/llm/router";
import { resetRateLimits } from "@/lib/request-limits";

const servers: Server[] = [];
async function serve(handler: RequestListener): Promise<string> {
  const s = createServer(handler);
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1`;
}
/** An address where nothing answers. */
async function closedPort(): Promise<string> {
  const url = await serve(() => undefined);
  await new Promise((r) => servers.pop()!.close(r));
  return url;
}
const provider = (id: ProviderDef["id"], baseURL: string): ProviderDef => ({ id, baseURL, apiKey: "k", model: `${id}-model`, supportsTools: true });
const piece = (text: string) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n`;
const usage = `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 7 } })}\n\ndata: [DONE]\n\n`;
const sse = { "content-type": "text/event-stream" };
const answers = (...parts: string[]): RequestListener => (_req, res) => {
  res.writeHead(200, sse);
  res.end(parts.join(""));
};
const dropsAfter = (text: string): RequestListener => (_req, res) => {
  res.writeHead(200, sse);
  res.write(text || ": waiting\n\n", () => setTimeout(() => res.destroy(), 20));
};
const plain: RequestListener = (_req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 2 } }));
};
const ask = [{ role: "user" as const, content: "hello there" }];
const read = async (stream: AsyncIterable<string>, into: string[] = []) => {
  for await (const t of stream) into.push(t);
  return into;
};
const usageRows = () => db.query.mock.calls.filter(([sql]) => /INSERT INTO ai_usage/.test(sql)).map(([, v]) => v!.slice(1));

beforeEach(() => {
  resetRateLimits();
  db.query.mockReset().mockResolvedValue([]);
  db.queryOne.mockReset().mockResolvedValue(null);
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => { s.closeAllConnections(); s.close(r); })));
});

describe("moving to the next provider", () => {
  it("does so when the first cannot be reached", async () => {
    catalogue.list = [provider("groq", await closedPort()), provider("gemini", await serve(plain))];
    expect(await completeWithTools(ask)).toMatchObject({ provider: "gemini" });
    catalogue.list = [provider("groq", "http://nowhere.invalid/v1"), provider("gemini", await serve(answers(piece("hi"), usage)))];
    expect(await read(await streamChat("ws1", ask))).toEqual(["hi"]);
  });

  it("does so when the first drops the line before any text", async () => {
    catalogue.list = [provider("groq", await serve(dropsAfter(""))), provider("gemini", await serve(answers(piece("hi"), usage)))];
    expect(await read(await streamChat("ws1", ask))).toEqual(["hi"]);
    expect(usageRows()).toEqual([["ws1", null, "chat", "gemini", "gemini-model", 11, 7, expect.any(Number)]]);
  });

  it("does so when the first takes the request and then says nothing", async () => {
    let asked = () => {};
    const waiting = new Promise<void>((r) => { asked = r; });
    const silent = await serve((_req, res) => { res.writeHead(200, sse); res.write(": waiting\n\n", () => asked()); });
    catalogue.list = [provider("groq", silent), provider("gemini", await serve(answers(piece("hi"), usage)))];
    const pause = setTimeout;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const answer = streamChat("ws1", ask);
      await waiting;
      await new Promise((r) => pause(r, 100));
      await vi.advanceTimersByTimeAsync(25_000);
      vi.useRealTimers();
      expect(await read(await answer)).toEqual(["hi"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not once text has been shown, and still records what was used", async () => {
    const second = vi.fn(answers(piece("other"), usage));
    catalogue.list = [provider("groq", await serve(dropsAfter(piece("half an ans")))), provider("gemini", await serve(second))];
    const seen: string[] = [];
    await expect(read(await streamChat("ws1", ask), seen)).rejects.toThrow();
    expect(seen).toEqual(["half an ans"]);
    expect(second).not.toHaveBeenCalled();
    expect(usageRows()).toEqual([["ws1", null, "chat", "groq", "groq-model", 3, 3, expect.any(Number)]]);
  });

  it("does not for a request the provider refused", async () => {
    const second = vi.fn(answers(piece("other"), usage));
    catalogue.list = [provider("groq", await serve((_q, res) => { res.writeHead(401); res.end("{}"); })), provider("gemini", await serve(second))];
    await expect(streamChat("ws1", ask)).rejects.toMatchObject({ status: 401 });
    expect(second).not.toHaveBeenCalled();
  });
});

describe("who pays", () => {
  it("records a stream the reader leaves early", async () => {
    catalogue.list = [provider("groq", await serve(answers(piece("one"), piece("two"), usage)))];
    for await (const text of await streamChat("ws1", ask)) {
      expect(text).toBe("one");
      break;
    }
    expect(usageRows()).toHaveLength(1);
  });

  it("records plain and JSON answers against the workspace", async () => {
    catalogue.list = [provider("groq", await serve(plain))];
    expect(await complete("ws1", ask)).toBe('{"ok":true}');
    expect(await completeJson("ws2", ask, "{}")).toEqual({ ok: true });
    expect(usageRows().map((r) => r[0])).toEqual(["ws1", "ws2"]);
  });

  it("calls no model once the budget is spent", async () => {
    const model = vi.fn(plain);
    catalogue.list = [provider("groq", await serve(model))];
    db.queryOne.mockImplementation(async (sql) => (/FROM ai_budgets/.test(sql) ? { monthly_cap_micros: 5, hard_stop: true } : { total: 5 }));
    for (const call of [() => complete("ws1", ask), () => completeJson("ws1", ask, "{}"), () => streamChat("ws1", ask)]) {
      const err = await call().then(() => null, (e: unknown) => e);
      expect(llmErrorResponse(err)?.status).toBe(402);
    }
    expect(model).not.toHaveBeenCalled();
  });

  it("limits one workspace without touching another", async () => {
    const model = vi.fn(plain);
    catalogue.list = [provider("groq", await serve(model))];
    const { limit } = AI_RATE_LIMITS[0];
    for (let i = 0; i < limit; i++) await complete("ws1", ask);
    const err = await complete("ws1", ask).then(() => null, (e: unknown) => e);
    const res = llmErrorResponse(err)!;
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(model).toHaveBeenCalledTimes(limit);
    await expect(complete("ws2", ask)).resolves.toBeTruthy();
  });
});
