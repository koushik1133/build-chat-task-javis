import { beforeEach, describe, expect, it, vi } from "vitest";

const q = vi.hoisted(() => ({ queryOne: vi.fn() }));
vi.mock("@/lib/dsql", () => ({ query: vi.fn(), queryOne: q.queryOne }));
vi.mock("@/lib/table-exists", () => ({ tableExists: vi.fn().mockResolvedValue(true) }));
vi.mock("@/lib/org-settings", () => ({ getOrgSettings: vi.fn() }));
vi.mock("@/lib/money/settings", () => ({ getBillingSettings: vi.fn() }));
vi.mock("@/lib/money/fx", () => ({ listFxRates: vi.fn(), convertMinor: vi.fn() }));
vi.mock("@/lib/notifications/outbox", () => ({ countUnreadInApp: vi.fn() }));
vi.mock("@/lib/credits/ledger", () => ({ getBalance: vi.fn() }));
vi.mock("@/lib/optimize", () => ({ runCashflow: vi.fn() }));
vi.mock("@/lib/demo/seed", () => ({ demoRowCount: vi.fn() }));

import { isWorkspaceEmpty } from "../summary";

/** Which table a COUNT query reads. */
const tableOf = (sql: string) => /FROM (\w+)/.exec(sql)?.[1] ?? "";

function withRows(rows: Record<string, number>, missing: string[] = []) {
  q.queryOne.mockImplementation(async (sql: string) => {
    const t = tableOf(sql);
    if (missing.includes(t)) throw new Error(`relation "${t}" does not exist`);
    return { n: rows[t] ?? 0 };
  });
}

beforeEach(() => q.queryOne.mockReset());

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
});
