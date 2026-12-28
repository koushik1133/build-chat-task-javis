import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RuleEntry } from "../types";

const query = vi.fn<(sql: string, p?: unknown[]) => Promise<unknown[]>>();
const queryOne = vi.fn<(sql: string, p?: unknown[]) => Promise<unknown>>();
vi.mock("@/lib/dsql", () => ({ query: (...a: [string, unknown[]?]) => query(...a), queryOne: (...a: [string, unknown[]?]) => queryOne(...a) }));
vi.mock("@/lib/table-exists", () => ({ tableExists: vi.fn(async () => true) }));

const settings = { enabled: true, start_date: "2026-01-01", base_currency: "USD" };
vi.mock("../accounts", () => ({ accountKeyMap: vi.fn(), getLedgerSettings: vi.fn(async () => settings) }));

const posted: RuleEntry[] = [];
const findBySource = vi.fn<(...a: unknown[]) => Promise<unknown>>();
vi.mock("../journal", () => ({
  baseRate: vi.fn(),
  findBySource: (...a: unknown[]) => findBySource(...a),
  reverseEntry: vi.fn(),
  postRuleEntry: vi.fn(async (_d: string, rule: RuleEntry) => {
    posted.push(rule);
    return { duplicate: false };
  }),
}));

const receiptUnit = vi.fn<(...a: unknown[]) => Promise<number>>(async () => 1000);
vi.mock("@/lib/procurement/ledger-cost", () => ({ receiptUnitForLedger: (...a: unknown[]) => receiptUnit(...a) }));
const noteRule = vi.fn<(...a: unknown[]) => Promise<RuleEntry | null>>();
vi.mock("@/lib/procurement/debit-note-ledger", () => ({ debitNoteRuleForId: (...a: unknown[]) => noteRule(...a) }));
const giftCards = vi.fn<(...a: unknown[]) => Promise<number>>(async () => 0);
vi.mock("@/lib/pos/giftcards", () => ({ giftCardMinorForPosSale: (...a: unknown[]) => giftCards(...a) }));

import { backfillLedger, syncDebitNote, syncPosSale, syncStockMovement } from "../posting";

const ctx = { settings: settings as never, from: "2026-01-01", silent: true };
const sum = (e: RuleEntry, account: string, side: "debit" | "credit") => e.lines.filter((l) => l.account === account).reduce((a, l) => a + l[side], 0);

beforeEach(() => {
  posted.length = 0;
  query.mockReset().mockResolvedValue([]);
  queryOne.mockReset();
  findBySource.mockReset().mockResolvedValue(null);
  receiptUnit.mockClear().mockResolvedValue(1000);
  noteRule.mockReset();
  giftCards.mockReset().mockResolvedValue(0);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("a goods receipt against a purchase order", () => {
  const movement = { id: "m1", product_id: "p1", kind: "receive", qty: 10, ref_kind: "purchase_order", ref_id: "po1", note: null, created_at: "2026-03-01T10:00:00Z", cost_minor: "900", currency: "USD", name: "Widget", track_stock: true };
  it("is valued at the price without tax, the same as the bill clears it", async () => {
    // The PO line says 1200 (tax included); the books take 1000 per unit.
    queryOne.mockImplementation(async (sql) => (/FROM stock_movements/.test(sql) ? movement : { items: JSON.stringify([{ product_id: "p1", description: "Widget", qty: 10, unit_minor: 1200 }]), currency: "EUR" }));
    const r = await syncStockMovement("org", "m1", ctx);
    expect(r.posted).toBe(1);
    expect(receiptUnit).toHaveBeenCalledWith("org", expect.objectContaining({ product_id: "p1", unit_minor: 1200 }));
    expect(sum(posted[0], "inventory", "debit")).toBe(10_000);
    expect(posted[0].currency).toBe("EUR");
  });

  it("falls back to the product's cost when the order has no line for it", async () => {
    queryOne.mockImplementation(async (sql) => (/FROM stock_movements/.test(sql) ? movement : { items: "[]", currency: "USD" }));
    await syncStockMovement("org", "m1", ctx);
    expect(receiptUnit).not.toHaveBeenCalled();
    expect(sum(posted[0], "inventory", "debit")).toBe(9000);
  });
});

describe("a till sale that sold gift cards", () => {
  const sale = { id: "s1", number: "POS-1", status: "completed", contact_id: null, currency: "USD", tax_breakdown: null, tax_minor: "0", tip_minor: "0", rounding_minor: "0", total_minor: "7000", completed_at: "2026-03-01T10:00:00Z", created_at: "2026-03-01T10:00:00Z", voided_at: null };
  beforeEach(() => {
    queryOne.mockResolvedValue(sale);
    query.mockImplementation(async (sql) => (/FROM pos_payments/.test(sql) ? [{ method: "card", amount_minor: "7000" }] : []));
  });

  it("owes the card value to the card holder instead of booking it as revenue", async () => {
    giftCards.mockResolvedValue(2000);
    await syncPosSale("org", "s1", ctx);
    expect(giftCards).toHaveBeenCalledWith("org", "s1");
    expect(sum(posted[0], "gift_card_liability", "credit")).toBe(2000);
    expect(sum(posted[0], "revenue", "credit")).toBe(5000);
  });

  it("books everything as revenue when no card was sold", async () => {
    await syncPosSale("org", "s1", ctx);
    expect(sum(posted[0], "gift_card_liability", "credit")).toBe(0);
    expect(sum(posted[0], "revenue", "credit")).toBe(7000);
  });
});

describe("supplier debit notes in the books", () => {
  const rule: RuleEntry = { source_kind: "debit_note", source_id: "dn1", source_event_id: "issue", entry_date: "2026-03-01", currency: "USD", memo: "Debit note DN-1", lines: [{ account: "ap", debit: 1200, credit: 0 }, { account: "inventory_adjustment", debit: 0, credit: 1200 }] };

  it("posts a note that was never booked", async () => {
    noteRule.mockResolvedValue(rule);
    const r = await syncDebitNote("org", "dn1", ctx);
    expect(r.posted).toBe(1);
    expect(findBySource).toHaveBeenCalledWith("org", "debit_note", "dn1", "issue");
    expect(posted[0].source_kind).toBe("debit_note");
  });

  it("leaves a note that is already booked, and one dated before the books begin", async () => {
    findBySource.mockResolvedValue({ id: "e1" });
    expect((await syncDebitNote("org", "dn1", ctx)).skipped).toBe(1);
    findBySource.mockResolvedValue(null);
    noteRule.mockResolvedValue({ ...rule, entry_date: "2025-12-31" });
    expect((await syncDebitNote("org", "dn1", ctx)).posted).toBe(0);
    expect(posted).toHaveLength(0);
  });

  it("is a phase of the backfill, so turning bookkeeping on later brings the notes in", async () => {
    noteRule.mockResolvedValue(rule);
    query.mockImplementation(async (sql) => (/FROM supplier_debit_notes/.test(sql) ? [{ id: "dn1" }] : []));
    const r = await backfillLedger("org", { from: "2026-01-01", cursor: "supplier_debit_notes:", limit: 50 });
    expect(r.posted).toBeGreaterThanOrEqual(1);
    expect(posted.map((p) => p.source_kind)).toContain("debit_note");
  });
});
