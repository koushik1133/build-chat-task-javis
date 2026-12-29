import { beforeEach, expect, it, vi } from "vitest";

/** Erasing a shopper also clears the hashed network address kept on their orders. */
const db = vi.hoisted(() => ({ query: vi.fn<(sql: string, params?: unknown[]) => Promise<unknown[]>>(async () => []) }));
vi.mock("@/lib/dsql", () => ({ ...db, withRetry: (fn: () => unknown) => fn(), isUndefinedColumn: (e: unknown) => (e as { code?: string })?.code === "42703" }));
vi.mock("@/lib/table-exists", () => ({ tableExists: async (t: string) => t === "orders" }));

import { eraseVisitsSubject } from "../visits";

const erase = () => eraseVisitsSubject("org", "c1", "ann@x.test", null, "Erased");
const at = (text: string) => db.query.mock.calls.findIndex(([sql]) => String(sql).includes(text));

beforeEach(() => void db.query.mockReset().mockResolvedValue([]));

it("clears the visitor hash while the orders can still be matched by email", async () => {
  await erase();
  expect(at("client_key = NULL")).toBeGreaterThanOrEqual(0);
  expect(at("client_key = NULL")).toBeLessThan(at("customer_email = ''"));
});

it("still erases before the column exists, and reports any other failure", async () => {
  const failWith = (code: string) =>
    db.query.mockImplementation(async (sql: string) => {
      if (sql.includes("client_key")) throw Object.assign(new Error("failed"), { code });
      return [];
    });
  failWith("42703");
  await erase();
  expect(at("customer_email = ''")).toBeGreaterThanOrEqual(0);
  failWith("08006");
  await expect(erase()).rejects.toThrow("failed");
});
