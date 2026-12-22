import { beforeEach, describe, expect, it, vi } from "vitest";

/** Goods sold on credit leave stock when the invoice is issued; the later payment takes nothing twice. */
const db = vi.hoisted(() => ({
  query: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown[]>>(async () => []),
  queryOne: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown>>(async () => null),
}));
vi.mock("@/lib/dsql", () => db);
vi.mock("@/lib/table-exists", () => ({ tableExists: vi.fn(async () => true) }));
const state = vi.hoisted(() => ({ getSystemState: vi.fn(async () => null), setSystemState: vi.fn(async () => undefined) }));
vi.mock("@/lib/system/state", () => state);
const stock = vi.hoisted(() => ({
  consumeForInvoice: vi.fn(async () => [{ product_id: "p1", qty: 3 }]),
  isInsufficientStock: (e: unknown) => e instanceof Error && e.name === "InsufficientStockError",
}));
vi.mock("@/lib/inventory/stock", () => stock);
const restock = vi.hoisted(() => ({ restockSoldGoods: vi.fn(async () => ({ restocked: [{ product_id: "p1", location_id: null, qty: 3 }], held_back: 0 })) }));
vi.mock("@/lib/inventory/restock", async (load) => ({ netConsumed: (await load<typeof import("@/lib/inventory/restock")>()).netConsumed, ...restock }));
vi.mock("@/lib/manufacturing/ledger-hooks", () => ({ ledgerHints: vi.fn(async (_d: string, list: unknown[]) => ({ items: list, lotTracked: new Set<string>() })) }));

import { issueStockForInvoice, reconcileStockForEditedInvoice, returnStockForVoidedInvoice, sweepInvoiceStock } from "@/lib/inventory/invoice-stock";

const items = JSON.stringify([{ description: "Widget", qty: 3, unit_minor: 500, product_id: "p1" }]);

describe("issueStockForInvoice", () => {
  beforeEach(() => {
    db.query.mockReset();
    db.queryOne.mockReset();
    stock.consumeForInvoice.mockClear();
  });
  const invoice = (status: string, quote: string | null = null) =>
    db.queryOne.mockImplementation(async (sql: string) => (/FROM invoices/.test(sql) ? { id: "inv1", status, items, quote_id: quote } : null));

  it("takes the goods out when the invoice is sent, converting the quote's reservation", async () => {
    invoice("sent", "q1");
    const out = await issueStockForInvoice("org", "inv1");
    expect(out).toEqual([{ product_id: "p1", qty: 3 }]);
    expect(stock.consumeForInvoice).toHaveBeenCalledWith("org", "inv1", expect.any(Array), { quoteId: "q1" });
  });
  it("does nothing for a draft or void invoice", async () => {
    invoice("draft");
    expect(await issueStockForInvoice("org", "inv1")).toEqual([]);
    invoice("void");
    expect(await issueStockForInvoice("org", "inv1")).toEqual([]);
    expect(stock.consumeForInvoice).not.toHaveBeenCalled();
  });
  it("leaves shop orders to their own flow", async () => {
    db.queryOne.mockImplementation(async (sql: string) => (/FROM invoices/.test(sql) ? { id: "inv1", status: "sent", items, quote_id: null } : /FROM orders/.test(sql) ? { id: "o1" } : null));
    expect(await issueStockForInvoice("org", "inv1")).toEqual([]);
    expect(stock.consumeForInvoice).not.toHaveBeenCalled();
  });
  it("is not an error when the shelf is short: sending an invoice is never blocked", async () => {
    invoice("sent");
    const err = new Error("short");
    err.name = "InsufficientStockError";
    stock.consumeForInvoice.mockRejectedValueOnce(err);
    expect(await issueStockForInvoice("org", "inv1")).toEqual([]);
  });
  it("an invoice with no product lines never reaches the stock ledger", async () => {
    db.queryOne.mockResolvedValue({ id: "inv1", status: "sent", items: JSON.stringify([{ description: "Labour", qty: 1, unit_minor: 100 }]), quote_id: null });
    expect(await issueStockForInvoice("org", "inv1")).toEqual([]);
    expect(stock.consumeForInvoice).not.toHaveBeenCalled();
  });
});

describe("returnStockForVoidedInvoice", () => {
  it("only acts on a void invoice and reports the units put back", async () => {
    db.queryOne.mockResolvedValueOnce({ status: "sent" });
    expect(await returnStockForVoidedInvoice("org", "inv1")).toBe(0);
    db.queryOne.mockResolvedValueOnce({ status: "void" });
    expect(await returnStockForVoidedInvoice("org", "inv1")).toBe(3);
  });
});

describe("sweepInvoiceStock", () => {
  beforeEach(() => {
    db.query.mockReset();
    db.queryOne.mockReset();
    state.getSystemState.mockReset();
    state.getSystemState.mockResolvedValue(null);
  });
  it("only looks at recent invoices with product lines and no stock taken yet", async () => {
    db.query.mockResolvedValue([]);
    await sweepInvoiceStock({ everyMs: 0 });
    const sql = String(db.query.mock.calls[0][0]);
    expect(sql).toMatch(/i\.status IN \('sent', 'partially_paid', 'overdue'\)/);
    expect(sql).toMatch(/NOT EXISTS \(SELECT 1 FROM stock_movements m WHERE m\.user_id = i\.user_id AND m\.ref_kind = 'invoice'/);
    expect(sql).toMatch(/i\.sent_at > \$1/);
  });
  it("leaves the last two minutes alone: a shop checkout marks its invoice sent just before it links the order", async () => {
    db.query.mockResolvedValue([]);
    await sweepInvoiceStock({ everyMs: 0 });
    const [sql, params] = db.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/i\.sent_at < \$3/);
    const settled = Date.parse(String(params[2]));
    expect(Date.now() - settled).toBeGreaterThanOrEqual(2 * 60_000 - 1000);
  });
  it("runs at most every few minutes", async () => {
    state.getSystemState.mockResolvedValue({ value: { at: new Date().toISOString() }, updatedAt: "" } as never);
    await sweepInvoiceStock();
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe("editing the lines of an issued invoice", () => {
  const setup = (lines: unknown[], moved: unknown[]) => {
    db.query.mockReset().mockImplementation(async (sql: string) => (/ref_kind = 'service_job'/.test(sql) ? [] : /FROM stock_movements/.test(sql) ? moved : []));
    db.queryOne.mockReset().mockImplementation(async (sql: string) => (/FROM invoices/.test(sql) ? { id: "inv1", status: "sent", items: JSON.stringify(lines), quote_id: null } : null));
    restock.restockSoldGoods.mockClear();
    stock.consumeForInvoice.mockClear();
  };
  const widget = (qty: number) => ({ description: "Widget", qty, unit_minor: 500, product_id: "p1" });
  const took = { product_id: "p1", location_id: null, kind: "consume", qty: 5 };

  it("puts back the units the invoice no longer has", async () => {
    setup([widget(2)], [took]);
    await reconcileStockForEditedInvoice("org", "inv1");
    expect(restock.restockSoldGoods).toHaveBeenCalledWith("org", expect.objectContaining({ invoiceId: "inv1", lines: [{ product_id: "p1", qty: 3 }], ref: { kind: "return", id: "inv1" } }));
  });

  it("puts everything back when the product line is removed", async () => {
    setup([{ description: "Labour", qty: 1, unit_minor: 100 }], [took]);
    await reconcileStockForEditedInvoice("org", "inv1");
    expect(restock.restockSoldGoods).toHaveBeenCalledWith("org", expect.objectContaining({ lines: [{ product_id: "p1", qty: 5 }] }));
    expect(stock.consumeForInvoice).not.toHaveBeenCalled();
  });

  it("puts nothing back twice, and takes added units", async () => {
    setup([widget(4)], [took, { product_id: "p1", location_id: null, kind: "receive", qty: 3 }]);
    await reconcileStockForEditedInvoice("org", "inv1");
    expect(restock.restockSoldGoods).not.toHaveBeenCalled();
    expect(stock.consumeForInvoice).toHaveBeenCalledTimes(1);
  });
});
