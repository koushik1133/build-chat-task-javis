import { beforeEach, describe, expect, it, vi } from "vitest";

/** Stock put back under a fixed name moves once, together with the row that says so. */
const st = vi.hoisted(() => ({ movements: new Set<string>(), onHand: 5, product: true, archived: false, failMove: false, levels: [] as unknown[] }));
vi.mock("@/lib/dsql", () => {
  const run = async (sql: string, v: unknown[] = []): Promise<unknown[]> => {
    if (/^SELECT id FROM stock_movements/.test(sql)) return st.movements.has(v[0] as string) ? [{ id: v[0] }] : [];
    if (/^INSERT INTO stock_movements/.test(sql)) return st.movements.has(v[0] as string) ? [] : (st.movements.add(v[0] as string), [{ id: v[0] }]);
    if (/^WITH lvl/.test(sql)) return st.failMove ? [] : ((st.onHand += v[3] as number), st.levels.push(v[2]), [{ id: "p1" }]);
    return [];
  };
  return {
    query: run,
    queryOne: async (sql: string, v?: unknown[]) => (await run(sql, v))[0] ?? null,
    withRetry: async <T,>(fn: () => Promise<T>) => fn(),
    transaction: async (fn: (c: unknown) => Promise<void>) => {
      const saved = new Set(st.movements);
      try {
        await fn({ query: async (sql: string, v: unknown[]) => ({ rows: await run(sql, v) }) });
      } catch (err) {
        st.movements = saved;
        throw err;
      }
    },
  };
});
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("../products", () => ({ getProduct: vi.fn(async () => (st.product ? { id: "p1", stock_on_hand: st.onHand } : null)), getProductsByIds: vi.fn() }));
vi.mock("../locations", () => ({ getLocation: vi.fn(async (_d: string, id: string) => ({ id, active: !st.archived })), findDefaultLocationId: vi.fn(async () => "main") }));
vi.mock("../levels", () => ({ ensureLevelRow: vi.fn(async () => undefined), availabilityFor: vi.fn() }));
vi.mock("../variants", () => ({ assertNotGroups: vi.fn(async () => undefined) }));

import { receiveOnce } from "../stock";

const go = () => receiveOnce("org", "m1", "p1", 3, "l1", { kind: "pos_refund", id: "r1" });
beforeEach(() => Object.assign(st, { movements: new Set<string>(), onHand: 5, product: true, archived: false, failMove: false, levels: [] }));

describe("receiveOnce", () => {
  it("moves the units the first time only", async () => {
    expect(await go()).toBe("received");
    expect(await go()).toBe("already");
    expect(st.onHand).toBe(8);
    expect(st.levels).toEqual(["l1"]);
  });
  it("leaves no trace when the stock could not move, so it can be tried again", async () => {
    st.failMove = true;
    await expect(go()).rejects.toThrow();
    expect(st.movements.size).toBe(0);
    st.failMove = false;
    expect(await go()).toBe("received");
  });
  it("uses the default location when the old one is archived, and says when the product is gone", async () => {
    st.archived = true;
    await go();
    expect(st.levels).toEqual(["main"]);
    st.product = false;
    expect(await receiveOnce("org", "m2", "p1", 1, null, { kind: "pos_refund", id: "r1" })).toBe("gone");
  });
});
