import { describe, expect, it } from "vitest";
import type { ExpenseDTO } from "@/lib/finance/expenses";
import type { TimeEntryDTO } from "@/lib/finance/time";
import { billableRows, billablesBody, chooseAll } from "../billables";

const t = (over: Partial<TimeEntryDTO>) => ({ id: "t1", description: "Call", started_at: "2026-02-01T10:00:00.000Z", minutes: 60, value_minor: 5000, currency: "USD", ref_kind: null, ref_id: null, ...over }) as TimeEntryDTO;
const e = (over: Partial<ExpenseDTO>) => ({ id: "e1", vendor: "Rail", description: null, category: "travel", spent_at: "2026-02-02T10:00:00.000Z", total_minor: 1200, currency: "usd", ref_kind: null, ref_id: null, ...over }) as ExpenseDTO;

describe("unbilled work for an invoice", () => {
  it("lists only the invoice's currency, newest first, and names the project", () => {
    const { rows, otherCurrency } = billableRows([t({ ref_kind: "project", ref_id: "p1" }), t({ id: "t2", currency: "EUR" })], [e({})], [{ id: "p1", name: "Website", contact_id: "c1" }], "USD");
    expect(rows.map((r) => r.key)).toEqual(["expense:e1", "time:t1"]);
    expect(rows[1].project?.name).toBe("Website");
    expect(otherCurrency).toBe(1);
  });

  it("sends each kind under its own name, only what is chosen, never text that does not fit a line", () => {
    const { rows } = billableRows([t({}), t({ id: "t2" }), t({ id: "long", description: "x".repeat(600) })], [e({})], [], "USD");
    expect(billablesBody(rows, new Set(["time:t2", "time:long", "expense:e1"]))).toEqual({ timeEntryIds: ["t2"], expenseIds: ["e1"] });
  });

  it("Choose all skips work without a price and stops at the invoice's line limit", () => {
    const { rows } = billableRows([t({}), t({ id: "t2", value_minor: 0 })], [e({})], [], "USD");
    expect(chooseAll(rows, 0)).toEqual(["expense:e1", "time:t1"]);
    expect(chooseAll(rows, 199)).toEqual(["expense:e1"]);
    expect(chooseAll(rows, 200)).toEqual([]);
  });
});
