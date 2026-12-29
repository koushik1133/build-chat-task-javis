import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A card payment can commit while an order is being cancelled (the hold ran out, or staff pressed cancel). The paid
 * invoice refuses to be voided, so the order must come back as paid rather than stay cancelled with the money taken.
 */
const db = vi.hoisted(() => ({
  query: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown[]>>(async () => []),
  queryOne: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown>>(async () => null),
  withRetry: vi.fn(async <T,>(fn: () => Promise<T>) => fn()),
}));
vi.mock("@/lib/dsql", () => db);
vi.mock("@/lib/table-exists", () => ({ tableExists: vi.fn(async () => true) }));
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/notifications/outbox", () => ({ enqueueNotification: vi.fn(async () => undefined) }));
const invoices = vi.hoisted(() => ({
  getInvoice: vi.fn(async () => ({ status: "paid" }) as { status: string }),
  listPayments: vi.fn(async () => [{ status: "succeeded", provider_ref: "pi_1" }]),
  recomputeInvoiceStatus: vi.fn(async () => null),
  voidInvoice: vi.fn(async () => undefined),
}));
vi.mock("@/lib/money/invoices", () => invoices);
vi.mock("@/lib/money/credit-notes", () => ({ refundPayment: vi.fn() }));
const stock = vi.hoisted(() => ({ consumeForOrder: vi.fn(async () => []), releaseForOrder: vi.fn(async () => [{ product_id: "p1", qty: 1 }]) }));
vi.mock("@/lib/inventory/stock", () => stock);
const cards = vi.hoisted(() => ({ returnToCard: vi.fn(async (..._a: unknown[]) => ({ ledgerId: "led2", replacement: null })) }));
vi.mock("@/lib/engagement/giftcards", () => cards);

import { finishUnpaidCancel, markOrderPaidForInvoice } from "@/lib/storefront/orders";

let status: string;
let channel: string | null;
const row = () => ({ id: "o1", user_id: "org1", number: "ORD-1", status, invoice_id: "inv1", contact_id: null, items: "[]", total_minor: 500, currency: "USD", customer_email: "a@x.test", customer_name: "A", created_at: "2026-12-21T00:00:00Z", updated_at: "2026-12-21T00:00:00Z" });

beforeEach(() => {
  status = "cancelled";
  channel = null;
  vi.clearAllMocks();
  invoices.getInvoice.mockResolvedValue({ status: "paid" });
  db.queryOne.mockImplementation(async (sql: string) => (/FROM orders/.test(sql) ? row() : null));
  db.query.mockImplementation(async (sql: string) => {
    if (/UPDATE orders SET status = 'paid'/.test(sql)) {
      if (status !== "cancelled" || channel !== null) return [];
      status = "paid";
      return [{ id: "o1" }];
    }
    return [];
  });
});

describe("payment that lands during a cancellation", () => {
  it("reopens the cancelled order as paid and takes the stock", async () => {
    const out = await markOrderPaidForInvoice("org1", "inv1");
    expect(out?.status).toBe("paid");
    expect(stock.consumeForOrder).toHaveBeenCalledTimes(1);
  });

  it("leaves a cancelled order alone when its invoice is not paid", async () => {
    invoices.getInvoice.mockResolvedValue({ status: "void" });
    const out = await markOrderPaidForInvoice("org1", "inv1");
    expect(out?.status).toBe("cancelled");
    expect(stock.consumeForOrder).not.toHaveBeenCalled();
  });

  it("never reopens an event ticket order: ticketing settles those itself", async () => {
    channel = "events";
    const out = await markOrderPaidForInvoice("org1", "inv1");
    expect(out?.status).toBe("cancelled");
    expect(stock.consumeForOrder).not.toHaveBeenCalled();
  });

  it("the cancel clean-up keeps the money: nothing released or voided once the invoice is paid", async () => {
    const released = await finishUnpaidCancel("org1", { id: "o1", invoice_id: "inv1", contact_id: null });
    expect(released).toBe(0);
    expect(status).toBe("paid");
    expect(stock.releaseForOrder).not.toHaveBeenCalled();
    expect(invoices.voidInvoice).not.toHaveBeenCalled();
  });

  it("an unpaid order is still released and voided", async () => {
    invoices.getInvoice.mockResolvedValue({ status: "sent" });
    const released = await finishUnpaidCancel("org1", { id: "o1", invoice_id: "inv1", contact_id: null });
    expect(released).toBe(1);
    expect(invoices.voidInvoice).toHaveBeenCalledWith("org1", "inv1");
  });

  it("puts back on the gift card only what an earlier refund did not", async () => {
    invoices.getInvoice.mockResolvedValue({ status: "sent" });
    db.query.mockImplementation(async (sql) => (/FROM invoice_payments/.test(sql) ? [{ provider_ref: "led1", amount_minor: "500", refunded_minor: "200" }, { provider_ref: "led0", amount_minor: "100", refunded_minor: "100" }] : []));
    db.queryOne.mockImplementation(async (sql) => (/FROM gift_card_ledger/.test(sql) ? { gift_card_id: "card1" } : /FROM orders/.test(sql) ? row() : null));
    await finishUnpaidCancel("org1", { id: "o1", invoice_id: "inv1", contact_id: null });
    expect(cards.returnToCard.mock.calls.map((c) => c.slice(1, 3))).toEqual([["card1", 300]]);
  });
});
