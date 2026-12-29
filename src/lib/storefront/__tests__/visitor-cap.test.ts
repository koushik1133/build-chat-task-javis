import { beforeEach, describe, expect, it, vi } from "vitest";

/** One visitor cannot hold a shop's stock with orders they never pay. */
const db = vi.hoisted(() => ({ query: vi.fn<(sql: string, params?: unknown[]) => Promise<unknown[]>>(async () => []) }));
vi.mock("@/lib/dsql", () => ({ ...db, queryOne: vi.fn(async () => null), withRetry: (fn: () => unknown) => fn(), isUndefinedColumn: (e: unknown) => (e as { code?: string })?.code === "42703" }));
const lock = vi.hoisted(() => {
  class WorkLockedError extends Error {}
  return { names: [] as string[], busy: false, WorkLockedError };
});
vi.mock("@/lib/system/work-lock", () => ({
  WorkLockedError: lock.WorkLockedError,
  withWorkLock: async (name: string, work: () => Promise<unknown>) => {
    if (lock.busy) throw new lock.WorkLockedError();
    lock.names.push(name);
    return work();
  },
}));

import { MAX_UNPAID_ORDERS, overUnpaidCap, shopClientKey, withUnpaidCap } from "../visitor-cap";

const line = (product_id: string, qty: number) => ({ description: "x", qty, unit_minor: 100, tax_rate_bp: 0, product_id });
const open = (n: number, qty = 1) => Array.from({ length: n }, () => ({ items: JSON.stringify([line("p1", qty)]) }));
const create = vi.fn(async () => ({ order: { id: "new" } }));
const run = (ip: string | null = "203.0.113.5", qty = 1, email = "a@x.test") =>
  withUnpaidCap("org", { ip, email }, [line("p1", qty)], { holdMinutes: 60, maxQty: 20 }, (why) => new Error(why), create);

beforeEach(() => {
  db.query.mockReset().mockResolvedValue([]);
  create.mockClear();
  lock.names = [];
  lock.busy = false;
});

describe("overUnpaidCap", () => {
  const o = (qty: number) => ({ items: [line("p1", qty)] });
  it("limits the number of orders and the units of one product across them", () => {
    const opts = { maxOrders: 3, maxQty: 20 };
    expect(overUnpaidCap([], [line("p1", 20)], opts)).toBe(false);
    expect(overUnpaidCap([o(10)], [line("p1", 10)], opts)).toBe(false);
    expect(overUnpaidCap([o(20)], [line("p1", 1)], opts)).toBe(true);
    expect(overUnpaidCap([o(20)], [line("p2", 20)], opts)).toBe(false);
    expect(overUnpaidCap([o(1), o(1), o(1)], [line("p2", 1)], opts)).toBe(true);
  });
});

describe("withUnpaidCap", () => {
  it("refuses the fourth unpaid order without creating it, whatever email is typed", async () => {
    db.query.mockResolvedValue(open(MAX_UNPAID_ORDERS));
    await expect(run()).rejects.toThrow("too_many_unpaid");
    await expect(run("203.0.113.5", 1, "someone-else@x.test")).rejects.toThrow("too_many_unpaid");
    expect(create).not.toHaveBeenCalled();
    const [sql, params] = db.query.mock.calls[0];
    // Paid and cancelled orders have another status, expired ones are older than the hold; ticket orders have a channel.
    expect(sql).toContain("client_key = $2 AND status = 'pending_payment' AND channel IS NULL AND created_at >= $3");
    expect(params?.[1]).toBe(shopClientKey("org", "203.0.113.5"));
    expect(Date.now() - new Date(String(params?.[2])).getTime()).toBeGreaterThanOrEqual(60 * 60_000 - 1000);
  });

  it("stores only a hash of the visitor on the order, under one lock per visitor", async () => {
    await run();
    const upd = db.query.mock.calls.find(([sql]) => String(sql).startsWith("UPDATE orders SET client_key"));
    expect(upd?.[1]).toEqual(["new", "org", shopClientKey("org", "203.0.113.5")]);
    expect(JSON.stringify(db.query.mock.calls)).not.toContain("203.0.113.5");
    expect(lock.names).toEqual([`shop-checkout:${shopClientKey("org", "203.0.113.5")}`]);
  });

  it("still takes orders, capped by email, before the column exists", async () => {
    db.query.mockImplementation(async (sql: string) => {
      if (sql.includes("client_key")) throw Object.assign(new Error("no column"), { code: "42703" });
      return [];
    });
    await expect(run()).resolves.toEqual({ order: { id: "new" } });
    expect(db.query.mock.calls.some(([sql, p]) => String(sql).includes("customer_email = $2") && p?.[1] === "a@x.test")).toBe(true);
  });

  it("uses a wide bucket for unknown visitors, no cap without a caller, and says busy when the wait is over", async () => {
    db.query.mockResolvedValue(open(20, 20));
    await run("unknown");
    await run(null);
    expect(create).toHaveBeenCalledTimes(2);
    lock.busy = true;
    await expect(run()).rejects.toThrow("busy");
  });
});
