import { expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ run: vi.fn(async () => ({ output: "done" })), queryOne: vi.fn(), query: vi.fn(async () => []) }));
vi.mock("@/lib/auth/scope", async (orig) => ({ ...(await orig<typeof import("@/lib/auth/scope")>()), requireScope: async () => ({ dataId: "org", userId: "u1", role: "owner", can: () => true }) }));
vi.mock("@/lib/dsql", () => ({ query: m.query, queryOne: m.queryOne }));
vi.mock("@/lib/agents/authority", () => ({ agentAuthors: async () => [], authorsOf: () => [], mergeAuthors: () => [] }));
vi.mock("@/lib/agents/principal", () => ({ principalFromScope: () => ({}) }));
vi.mock("@/lib/agent-runner", () => ({ runAgentJob: m.run }));

import type { NextRequest } from "next/server";
import { POST } from "@/app/api/agents/swarms/[id]/run/route";
import { AI_RATE_LIMITS, assertAiRate } from "@/lib/llm/limits";

it("counts every agent in a team, and says why the team stopped", async () => {
  m.queryOne.mockImplementation(async (sql: string) =>
    /FROM agent_swarms/.test(sql) ? { nodes: JSON.stringify([1, 2, 3].map((order) => ({ agentId: `a${order}`, order }))) } : { id: "a", name: "Bot", template_id: "t" }
  );
  // Room for two more calls this minute; the team has three agents.
  for (let i = 0; i < AI_RATE_LIMITS[0].limit - 2; i++) await assertAiRate("org");
  const req = new Request("http://x/api", { method: "POST", body: JSON.stringify({ input: "go" }) }) as NextRequest;
  const text = await (await POST(req, { params: Promise.resolve({ id: "s1" }) })).text();
  expect(m.run).toHaveBeenCalledTimes(2);
  expect(text).toMatch(/made a lot of AI requests/);
  expect(m.query).toHaveBeenCalledWith(expect.stringContaining("status = 'failed'"), [expect.any(String), "org"]);
});
