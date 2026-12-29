import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What Home costs the database: one settings read, no writes, and independent reads sent together. Every query is
 * held until nothing else can be sent without an answer, so each "round" is one step of serial waiting.
 */

const db = vi.hoisted(() => {
  const state = { sent: [] as string[], rounds: 0, waiting: [] as Array<() => void> };
  const answer = (sql: string): unknown[] => {
    if (/SELECT settings FROM organizations/.test(sql)) {
      return [{ settings: JSON.stringify({ currency: "USD", timezone: "America/New_York", locale: "en", business_type: "salon" }) }];
    }
    // Money in a second currency, so the exchange rates (which can only be asked for afterwards) are asked for too.
    if (/FROM invoice_payments/.test(sql)) return [{ currency: "EUR", this_m: 100, last_m: 0, today: 0 }];
    if (/FROM ai_credit_accounts/.test(sql)) return [{ balance: 900 }];
    return [];
  };
  const send = (sql: string): Promise<unknown[]> => {
    state.sent.push(sql);
    return new Promise((resolve) => {
      state.waiting.push(() => resolve(answer(sql)));
      if (state.waiting.length > 1) return;
      setTimeout(() => {
        state.rounds++;
        state.waiting.splice(0).forEach((go) => go());
      }, 0);
    });
  };
  return { state, send };
});

vi.mock("@/lib/dsql", () => ({
  query: vi.fn((sql: string) => db.send(sql)),
  queryOne: vi.fn(async (sql: string) => (await db.send(sql))[0] ?? null),
  withRetry: async <T>(fn: () => Promise<T>) => fn(),
}));
vi.mock("@/lib/table-exists", () => ({ tableExists: vi.fn(async () => true) }));

import { buildHomeSummary } from "../summary";
import { getOnboardingStatus } from "@/lib/onboarding/status";

const sent = (re: RegExp) => db.state.sent.filter((s) => re.test(s));
const writes = () => sent(/^\s*(INSERT|UPDATE|DELETE)\b/i);

beforeEach(() => {
  db.state.sent = [];
  db.state.rounds = 0;
});

describe("what Home costs", () => {
  it("reads the settings once, writes nothing and waits at most three times", async () => {
    const summary = await buildHomeSummary({ dataId: "org", userId: "me", can: () => true }, new Date("2026-12-22T15:00:00Z"));
    expect(summary.timezone).toBe("America/New_York");
    expect(summary.businessType).toBe("salon");
    expect(summary.kpis?.find((k) => k.key === "credits")?.value).toBe("900");
    expect(sent(/\borganizations\b/)).toHaveLength(1);
    expect(writes()).toEqual([]);
    expect(sent(/FROM bookings b LEFT JOIN booking_types t ON t\.id = b\.booking_type_id\s+WHERE b\.user_id = \$1 AND b\.status = 'confirmed' AND b\.starts_at >= \$2 AND b\.starts_at < \$3/)).toHaveLength(1);
    expect(db.state.rounds).toBeLessThanOrEqual(3);
    // One of these is the unanswered quotes in "Needs you", sent together with the rest.
    expect(db.state.sent.length).toBeLessThanOrEqual(32);
  });

  it("asks for the setup checklist in one round, with one settings read", async () => {
    await getOnboardingStatus("org", "org-id");
    expect(sent(/SELECT settings FROM organizations/)).toHaveLength(1);
    expect(writes()).toEqual([]);
    expect(db.state.rounds).toBe(1);
  });
});
