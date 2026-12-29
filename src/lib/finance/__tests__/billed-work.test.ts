import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn<(sql: string, p?: unknown[]) => Promise<unknown[]>>();
const queryOne = vi.fn<(sql: string, p?: unknown[]) => Promise<unknown>>();
vi.mock("@/lib/dsql", () => ({ query: (...a: [string, unknown[]?]) => query(...a), queryOne: (...a: [string, unknown[]?]) => queryOne(...a) }));
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn() }));

import { deleteExpense, updateExpense } from "@/lib/finance/expenses";
import { deleteTimeEntry, updateTimeEntry } from "@/lib/finance/time";

const time = (over: Record<string, unknown> = {}) => ({
  id: "t1", user_id: "org", member_id: null, ref_kind: null, ref_id: null, description: "Call", started_at: "2026-02-03T09:00:00.000Z", ended_at: "2026-02-03T10:00:00.000Z",
  minutes: 60, rate_minor: "12000", currency: "USD", billable: true, invoice_id: null, created_at: "2026-02-03T10:00:00.000Z", ...over,
});
const expense = (over: Record<string, unknown> = {}) => ({
  id: "e1", user_id: "org", category: "general", vendor: "Depot", description: "Paint", amount_minor: "500", currency: "USD", tax_minor: "0", spent_at: "2026-02-03T09:00:00.000Z",
  receipt_url: null, ref_kind: null, ref_id: null, billable: true, invoice_id: null, created_by: null, created_at: "2026-02-03T09:00:00.000Z", ...over,
});
const written = () => query.mock.calls.map(([sql]) => sql);

beforeEach(() => {
  query.mockReset().mockResolvedValue([{ id: "x" }]);
  queryOne.mockReset();
});

describe("a time entry and its invoice", () => {
  it("refuses an amount change, or a delete, when it was billed between the read and the write", async () => {
    for (const patch of [{ rate_minor: 9000 }, { minutes: 30 }, { currency: "EUR" }, { ended_at: "2026-02-03T11:00:00.000Z" }]) {
      query.mockReset().mockResolvedValue([]);
      queryOne.mockReset().mockResolvedValueOnce(time()).mockResolvedValue(time({ invoice_id: "inv" }));
      await expect(updateTimeEntry("org", "t1", patch)).rejects.toThrow("cannot change after the entry was invoiced");
      expect(written()[0]).toContain("AND invoice_id IS NULL RETURNING id");
    }
    queryOne.mockReset().mockResolvedValueOnce(time()).mockResolvedValue(time({ invoice_id: "inv" }));
    await expect(deleteTimeEntry("org", "t1")).rejects.toThrow("cannot be deleted");
    expect(written().at(-1)).toMatch(/^DELETE .*AND invoice_id IS NULL RETURNING id$/);
  });

  it("refuses another currency once billed, and still saves a description sent with the same currency", async () => {
    queryOne.mockResolvedValue(time({ invoice_id: "inv" }));
    await expect(updateTimeEntry("org", "t1", { currency: "EUR" })).rejects.toThrow("cannot change after the entry was invoiced");
    expect(query).not.toHaveBeenCalled();
    await updateTimeEntry("org", "t1", { description: "Long call", currency: "USD" });
    expect(written()).toEqual(["UPDATE time_entries SET description = $3 WHERE id = $1 AND user_id = $2 RETURNING id"]);
  });

  it("does not write, or guard on, amounts that are sent unchanged", async () => {
    queryOne.mockResolvedValue(time());
    await updateTimeEntry("org", "t1", { description: "Long call", rate_minor: 12000, currency: "USD", minutes: 60, started_at: "2026-02-03T09:00:00Z" });
    expect(written()).toEqual(["UPDATE time_entries SET description = $3 WHERE id = $1 AND user_id = $2 RETURNING id"]);
  });

  it("says not found when it was deleted meanwhile", async () => {
    query.mockResolvedValue([]);
    queryOne.mockResolvedValueOnce(time()).mockResolvedValue(null);
    await expect(updateTimeEntry("org", "t1", { rate_minor: 1 })).rejects.toThrow("Time entry not found");
    queryOne.mockReset().mockResolvedValueOnce(time()).mockResolvedValue(null);
    expect(await deleteTimeEntry("org", "t1")).toBe(false);
  });
});

describe("an expense and its invoice", () => {
  it("refuses an amount change, or a delete, when it was billed between the read and the write", async () => {
    for (const patch of [{ amount_minor: 900 }, { tax_minor: 10 }, { currency: "EUR" }]) {
      query.mockReset().mockResolvedValue([]);
      queryOne.mockReset().mockResolvedValueOnce(expense()).mockResolvedValue(expense({ invoice_id: "inv" }));
      await expect(updateExpense("org", "e1", patch)).rejects.toThrow("cannot change after the expense was invoiced");
      expect(written()[0]).toContain("AND invoice_id IS NULL RETURNING id");
    }
    queryOne.mockReset().mockResolvedValueOnce(expense()).mockResolvedValue(expense({ invoice_id: "inv" }));
    await expect(deleteExpense("org", "e1")).rejects.toThrow("cannot be deleted");
  });

  it("saves a description without touching amounts that are sent unchanged", async () => {
    queryOne.mockResolvedValue(expense());
    await updateExpense("org", "e1", { description: "Blue paint", amount_minor: 500, tax_minor: 0, currency: "USD" });
    expect(written()).toEqual(["UPDATE expenses SET description = $3 WHERE id = $1 AND user_id = $2 RETURNING id"]);
  });
});
