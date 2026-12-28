import { beforeEach, describe, expect, it, vi } from "vitest";

/** A sale interrupted after it issued gift cards leaves no live card behind when it is rolled back. */
const db = vi.hoisted(() => ({
  query: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown[]>>(async () => []),
  queryOne: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown>>(async () => null),
  withRetry: vi.fn(async <T,>(fn: () => Promise<T>) => fn()),
  transaction: vi.fn(),
}));
vi.mock("@/lib/dsql", () => db);

import { recoverStaleSale } from "@/lib/pos/sales";

beforeEach(() => {
  db.query.mockReset();
  db.query.mockImplementation(async (sql: string) => {
    if (/UPDATE pos_sales SET updated_at/.test(sql)) return [{ cart: null }];
    if (/FROM gift_card_ledger .*kind = 'issue'/.test(sql)) return [{ gift_card_id: "card1" }];
    return [];
  });
});

describe("recoverStaleSale", () => {
  it("removes the gift cards the dead sale issued", async () => {
    expect(await recoverStaleSale("org1", "sale1")).toBe(true);
    const lookup = db.query.mock.calls.find((c) => /kind = 'issue'/.test(String(c[0])));
    expect(lookup?.[1]).toEqual(["org1", "pos:sale1:%"]);
    expect(db.query).toHaveBeenCalledWith("DELETE FROM gift_cards WHERE id = $1 AND user_id = $2", ["card1", "org1"]);
  });
});
