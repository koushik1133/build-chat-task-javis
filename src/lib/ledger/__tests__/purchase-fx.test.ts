import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RuleEntry } from "../types";

const query = vi.fn<(sql: string, p?: unknown[]) => Promise<unknown[]>>();
const queryOne = vi.fn<(sql: string, p?: unknown[]) => Promise<unknown>>();
vi.mock("@/lib/dsql", () => ({ query: (...a: [string, unknown[]?]) => query(...a), queryOne: (...a: [string, unknown[]?]) => queryOne(...a) }));
vi.mock("@/lib/table-exists", () => ({ tableExists: vi.fn(async () => true) }));

const settings = { enabled: true, start_date: "2026-01-01", base_currency: "USD" };
vi.mock("../accounts", () => ({
  accountKeyMap: vi.fn(async () => new Map([["ap", "a-ap"], ["grni", "a-grni"], ["fx_gain_loss", "a-fx"]])),
  getLedgerSettings: vi.fn(async () => settings),
}));

const posted: RuleEntry[] = [];
vi.mock("../journal", () => ({
  baseRate: vi.fn(async () => ({ rate: 1.15, found: true })),
  findBySource: vi.fn(async () => null),
  reverseEntry: vi.fn(),
  postRuleEntry: vi.fn(async (_d: string, rule: RuleEntry) => {
    posted.push(rule);
    return { duplicate: false };
  }),
}));

import { postStockBeforeRecost, syncBill } from "../posting";

const ctx = { settings: settings as never, from: "2026-01-01", silent: true };
const bill = { id: "b1", number: "BILL-000001", status: "open", currency: "EUR", items: "[]", subtotal_minor: "0", tax_minor: "0", total_minor: "0", issued_at: "2026-03-01T00:00:00Z", created_at: "2026-03-01T00:00:00Z", purchase_order_id: "po1", supplier_name: "S" };

/** What the journal holds on each account for this purchase: own-currency and base balances (debit positive). */
function journal(ap: { own: string; base: string }, grni: { own: string; base: string }) {
  queryOne.mockImplementation(async (sql, p) => {
    if (/FROM journal_lines/.test(sql)) return { ...(p?.[1] === "a-ap" ? ap : grni), foreign_lines: "0", moved: "0" };
    if (/FROM supplier_bills b/.test(sql)) return bill;
    if (/FROM supplier_bills WHERE/.test(sql)) return { id: "b1", number: bill.number, currency: "EUR", purchase_order_id: "po1" };
    return null;
  });
}
const fx = (key: string) => posted.find((e) => e.source_kind === "fx_difference" && e.source_event_id === `${key}:1`);

beforeEach(() => {
  posted.length = 0;
  query.mockReset().mockResolvedValue([]);
  queryOne.mockReset();
});

describe("a foreign-currency purchase booked at more than one rate", () => {
  it("moves what is left on a settled payables and goods-received account to exchange gain or loss", async () => {
    // Paid and returned in full, received at 1.10 and billed at 1.15: 72 left on payables, 450 on goods received.
    journal({ own: "0", base: "-72" }, { own: "0", base: "450" });
    await syncBill("org", "b1", ctx);
    const ap = fx("ap")!;
    expect(ap.lines).toEqual([
      expect.objectContaining({ account: "ap", base_debit: 72, base_credit: 0 }),
      expect.objectContaining({ account: "fx_gain_loss", base_debit: 0, base_credit: 72 }),
    ]);
    const grni = fx("grni")!;
    expect(grni.lines).toEqual([
      expect.objectContaining({ account: "grni", base_debit: 0, base_credit: 450 }),
      expect.objectContaining({ account: "fx_gain_loss", base_debit: 450, base_credit: 0 }),
    ]);
  });

  it("leaves an account alone while something is still owed or awaited in the purchase currency", async () => {
    journal({ own: "-9360", base: "-10764" }, { own: "-3000", base: "-3300" });
    await syncBill("org", "b1", ctx);
    expect(posted.filter((e) => e.source_kind === "fx_difference")).toEqual([]);
  });

  it("does nothing when the rates matched", async () => {
    journal({ own: "0", base: "0" }, { own: "0", base: "0" });
    await syncBill("org", "b1", ctx);
    expect(posted.filter((e) => e.source_kind === "fx_difference")).toEqual([]);
  });
});

describe("stock waiting to be booked when a product's cost is about to change", () => {
  it("is booked first, at the cost it moved at", async () => {
    query.mockImplementation(async (sql) => (/FROM stock_movements/.test(sql) ? [{ id: "m1" }] : []));
    queryOne.mockImplementation(async () => ({ id: "m1", product_id: "p1", kind: "consume", qty: 2, ref_kind: "order", ref_id: "o1", note: null, created_at: "2026-03-01T10:00:00Z", cost_minor: "210", currency: "USD", name: "Soap", track_stock: true }));
    await postStockBeforeRecost("org", ["p1"]);
    expect(posted).toHaveLength(1);
    expect(posted[0].lines.find((l) => l.account === "cogs")?.debit).toBe(420);
  });

  it("does nothing while bookkeeping is off", async () => {
    settings.enabled = false;
    await postStockBeforeRecost("org", ["p1"]);
    expect(query).not.toHaveBeenCalled();
    settings.enabled = true;
  });
});
