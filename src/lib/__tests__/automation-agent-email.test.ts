import { expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@/lib/dsql", () => ({ query: async () => [], queryOne: async () => null }));
vi.mock("@/lib/agent-runner", () => ({ runAgentJob: async () => ({ runId: "r1", output: "Report", agent: { name: "Bot", role: "Analyst" } }) }));
vi.mock("@/lib/notifications/direct", () => ({ sendDirectEmail: m.send }));

import { executeAutomationAction } from "@/lib/automation-executor";

it("says when an agent's report could not be emailed, and why", async () => {
  const run = () => executeAutomationAction("Deploy Agent", { agent_id: "a1", deliver_via: ["email"], to: "c@client.co" }, { workflow_name: "w", trigger: "t", user_id: "org" }, null);
  m.send.mockResolvedValueOnce({ success: false, limited: true, message: "This workspace has reached its limit of 300 emails a day." });
  expect(await run()).toMatchObject({ success: true, message: "Agent ran — output saved (stored)", detail: expect.stringMatching(/email was not sent: .*limit of 300/) });
  m.send.mockResolvedValueOnce({ success: true, message: "ok" });
  expect(await run()).toMatchObject({ message: "Agent ran — output saved (email)", detail: "Run ID: r1" });
});
