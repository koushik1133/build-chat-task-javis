/** AI spend and caps are US dollars. A business that sells in another currency must not see them labelled as its own. */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/scope", () => ({ requireScope: vi.fn(async () => ({ dataId: "org", userId: "u1" })), scopeErrorResponse: () => null }));
vi.mock("@/lib/dsql", () => ({ query: vi.fn(async () => []), queryOne: vi.fn(async () => null) }));
vi.mock("@/lib/llm/budgets", () => ({ getBudget: vi.fn(async () => null) }));
vi.mock("@/lib/llm/providers", () => ({ describeProviders: () => [] }));
vi.mock("@/lib/org-settings", () => ({ getOrgSettings: vi.fn(async () => ({ currency: "GBP" })) }));

import { GET } from "@/app/api/ai/usage/route";

describe("GET /api/ai/usage", () => {
  it("names the currency the costs are metered in", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect((await res.json()).currency).toBe("USD");
  });
});
