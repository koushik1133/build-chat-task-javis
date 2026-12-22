import { beforeEach, describe, expect, it, vi } from "vitest";

const q = vi.hoisted(() => ({ queryOne: vi.fn(), tableExists: vi.fn() }));
vi.mock("@/lib/dsql", () => ({ query: vi.fn(), queryOne: q.queryOne }));
vi.mock("@/lib/table-exists", () => ({ tableExists: q.tableExists }));
vi.mock("@/lib/money/fx", () => ({ listFxRates: vi.fn(), convertMinor: vi.fn() }));
vi.mock("@/lib/notifications/outbox", () => ({ countUnreadInApp: vi.fn() }));
vi.mock("@/lib/credits/ledger", () => ({ peekBalance: vi.fn() }));
vi.mock("@/lib/optimize", () => ({ runCashflow: vi.fn() }));
vi.mock("@/lib/demo/seed", () => ({ demoRowCount: vi.fn() }));

import { isWorkspaceEmpty } from "../summary";

function withRows(rows: Record<string, number>, missing: string[] = [], unreadable: string[] = []) {
  q.tableExists.mockImplementation(async (t: string) => !missing.includes(t));
  q.queryOne.mockImplementation(async (sql: string) => {
    const tables = [...sql.matchAll(/FROM (\w+)/g)].map((m) => m[1]);
    const bad = tables.find((t) => missing.includes(t) || unreadable.includes(t));
    if (bad) throw new Error(`relation "${bad}" does not exist`);
    if (sql.includes("EXISTS")) return { used: tables.some((t) => (rows[t] ?? 0) > 0) };
    return { n: rows[tables[0]] ?? 0 };
  });
}

beforeEach(() => {
  q.queryOne.mockReset();
  q.tableExists.mockReset();
});

describe("home empty check", () => {
  it("a brand new workspace is empty", async () => {
    withRows({});
    expect(await isWorkspaceEmpty("org")).toBe(true);
  });

  it("a shop that has only rung up till sales is not empty", async () => {
    withRows({ pos_sales: 12 });
    expect(await isWorkspaceEmpty("org")).toBe(false);
  });

  it.each(["orders", "invoices", "fund_donations", "crm_contacts", "quotes", "bookings", "tickets"])("%s alone ends the empty state", async (table) => {
    withRows({ [table]: 1 });
    expect(await isWorkspaceEmpty("org")).toBe(false);
  });

  it("a module that was never set up does not break the check", async () => {
    withRows({ invoices: 2 }, ["pos_sales", "fund_donations", "orders"]);
    expect(await isWorkspaceEmpty("org")).toBe(false);
    withRows({}, ["pos_sales", "fund_donations", "orders"]);
    expect(await isWorkspaceEmpty("org")).toBe(true);
  });

  it("asks once, whatever the number of modules", async () => {
    withRows({ invoices: 2 });
    expect(await isWorkspaceEmpty("org")).toBe(false);
    expect(q.queryOne).toHaveBeenCalledTimes(1);
  });

  it("still finds the others when one table cannot be read", async () => {
    withRows({ invoices: 2 }, [], ["quotes"]);
    expect(await isWorkspaceEmpty("org")).toBe(false);
  });
});
