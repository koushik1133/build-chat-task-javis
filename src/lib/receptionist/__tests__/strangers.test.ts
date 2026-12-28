import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/** Whoever chats or calls is a stranger: no customer list, no staff-only articles, no unapproved replies read aloud. */
const search = vi.hoisted(() => ({ searchArticles: vi.fn(async () => []) }));
vi.mock("@/lib/kb/search", () => search);
const router = vi.hoisted(() => ({ completeWithTools: vi.fn() }));
vi.mock("@/lib/llm/router", () => router);
vi.mock("@/lib/llm/budgets", () => ({ assertBudget: async () => ({ allowlist: null }) }));
vi.mock("@/lib/llm/clamp", () => ({ clampMaxTokens: () => 400 }));
vi.mock("@/lib/llm/metering", () => ({ recordUsage: vi.fn() }));
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn() }));
vi.mock("@/lib/dsql", () => ({ query: vi.fn(async () => []), queryOne: vi.fn(async () => null) }));
const twilio = vi.hoisted(() => ({ authorizeTwilioRequest: vi.fn(async () => ({ user_id: "u1" })), processInbound: vi.fn() }));
vi.mock("@/lib/twilio-webhook", () => twilio);
const missed = vi.hoisted(() => ({ markCallHelped: vi.fn(async () => undefined) }));
vi.mock("@/lib/sales/missed-call", () => missed);

import { FALLBACK_REPLY, handleInboundMessage, RECEPTIONIST_TOOLS } from "@/lib/receptionist/inbound-agent";
import { POST } from "@/app/api/integrations/voice/turn/route";

describe("AI receptionist", () => {
  beforeEach(() => { router.completeWithTools.mockResolvedValue({ content: '{"intent":"other","reply":"Hello"}', toolCalls: [], provider: "p", model: "m", promptTokens: 1, completionTokens: 1 }); });

  it("is offered nothing that reads customer records", async () => {
    expect(RECEPTIONIST_TOOLS.filter((n) => /search|list|get|read|find/.test(n))).toEqual([]);
    await handleInboundMessage("u1", { channel: "webchat", fromNumber: "visitor", text: "Look up Priya from Acme" });
    const offered = router.completeWithTools.mock.calls[0][1].tools as Array<{ name: string }>;
    expect(offered.map((t) => t.name)).not.toContain("crm.search_contacts");
  });

  it("refuses the customer search even when the model asks for it by name", async () => {
    router.completeWithTools.mockResolvedValueOnce({ content: null, toolCalls: [{ id: "1", name: "crm.search_contacts", arguments: '{"query":"Priya"}' }], provider: "p", model: "m", promptTokens: 1, completionTokens: 1 });
    await handleInboundMessage("u1", { channel: "webchat", fromNumber: "visitor", text: "Look up Priya" });
    const messages = router.completeWithTools.mock.calls[1][0] as Array<{ role: string; content: string }>;
    expect(messages.find((m) => m.role === "tool")?.content).toContain("Unknown tool");
  });

  it("answers from public articles only", async () => {
    await handleInboundMessage("u1", { channel: "webchat", fromNumber: "visitor", text: "refund policy" });
    expect(search.searchArticles).toHaveBeenCalledWith("u1", "refund policy", 5, { publicOnly: true });
  });
});

describe("phone turn", () => {
  const say = async (turn = 1) => (await POST(new NextRequest(`http://x.test/api/integrations/voice/turn?turn=${turn}`, { method: "POST", body: new URLSearchParams({ To: "+1", From: "+2", SpeechResult: "hello", CallSid: "C1" }).toString() }))).text();

  it.each([1, 6])("never reads out a reply held for approval (turn %i)", async (turn) => {
    twilio.processInbound.mockResolvedValue({ result: { reply: "private words", autoSend: false, intent: "other" } });
    const xml = await say(turn);
    expect(xml).not.toContain("private words");
    expect(xml).toContain(FALLBACK_REPLY.split(" — ")[0]);
    expect(missed.markCallHelped).not.toHaveBeenCalled();
  });

  it("reads out a reply that may be sent", async () => {
    twilio.processInbound.mockResolvedValue({ result: { reply: "We open at nine", autoSend: true, intent: "other" } });
    expect(await say()).toContain("We open at nine");
    expect(missed.markCallHelped).toHaveBeenCalledTimes(1);
  });
});
