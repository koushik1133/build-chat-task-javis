import { describe, expect, it, vi } from "vitest";

/** Home no longer opens the AI-credit account just by being looked at, so the assistant must not read "n/a" there. */

const q = vi.hoisted(() => {
  type Read = (sql: string) => Promise<unknown>;
  return { query: vi.fn<Read>(async () => []), queryOne: vi.fn<Read>(async () => null) };
});
vi.mock("@/lib/dsql", () => ({ query: q.query, queryOne: q.queryOne, withRetry: async <T>(fn: () => Promise<T>) => fn() }));

import { buildModuleContext } from "../context-builders";
import { FREE_GRANT_CREDITS } from "@/lib/credits/packs";

describe("the assistant's settings summary", () => {
  it("shows the welcome credits for an account not opened yet, and writes nothing", async () => {
    const text = await buildModuleContext("org", "settings");
    expect(text).toContain(`credit balance ${FREE_GRANT_CREDITS}`);
    const sent = [...q.query.mock.calls, ...q.queryOne.mock.calls].map((c) => c[0]);
    expect(sent.filter((s) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(s))).toEqual([]);
  });

  it("shows the stored balance of an open account", async () => {
    q.queryOne.mockImplementation(async (sql: string) => (sql.includes("ai_credit_accounts") ? { balance: "42" } : null));
    expect(await buildModuleContext("org", "settings")).toContain("credit balance 42");
  });
});
