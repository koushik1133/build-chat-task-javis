import { beforeEach, describe, expect, it, vi } from "vitest";

/** Units that were settled once cannot be returned again, and store credit counts against what can be refunded. */
const db = vi.hoisted(() => ({
  query: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown[]>>(async () => []),
  queryOne: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown>>(async () => null),
  isUndefinedColumn: () => false,
}));
vi.mock("@/lib/dsql", () => db);
vi.mock("@/lib/table-exists", () => ({ tableExists: vi.fn(async () => true) }));
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/notifications/outbox", () => ({ enqueueNotification: vi.fn(async () => undefined) }));
vi.mock("@/lib/audit", () => ({ recordAudit: vi.fn(async () => undefined) }));
const restock = vi.hoisted(() => ({ restockSoldGoods: vi.fn(async () => ({ restocked: [], held_back: 0 })) }));
vi.mock("@/lib/inventory/restock", () => restock);
const orders = vi.hoisted(() => ({
  refundOrder: vi.fn(async (_d: string, _o: unknown, opts: { amount_minor: number }) => opts.amount_minor),
  getOrder: vi.fn(async () => ({
    id: "o1", number: "ORD-1", status: "paid", invoice_id: "inv1", contact_id: null, currency: "USD", customer_email: "a@x.test", customer_name: "A",
    items: [{ description: "Mug", qty: 2, unit_minor: 5000, product_id: "p1" }], subtotal_minor: 10000, tax_minor: 0,
  })),
}));
vi.mock("@/lib/storefront/orders", () => orders);
vi.mock("@/lib/storefront/settings", () => ({ getStorefront: vi.fn(async () => ({ title: "Shop" })) }));
vi.mock("@/lib/money/invoices", () => ({
  getInvoice: vi.fn(async () => ({ id: "inv1" })),
  listPayments: vi.fn(async () => [{ status: "succeeded", amount_minor: 10000, refunded_minor: 0 }]),
}));

import { listPayments } from "@/lib/money/invoices";
import { markReturnReceived, normalizeReturnLines, refundReturn } from "@/lib/shipping/returns";

const ret = (over: Record<string, unknown> = {}) => ({ id: "r1", user_id: "org1", order_id: "o1", contact_id: null, status: "received", reason: "x", items: JSON.stringify([{ product_id: "p1", description: "Mug", qty: 1 }]), resolution: "refund", notes: null, refund_minor: 0, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", ...over });
const mug = [{ product_id: "p1", qty: 2 }];
const order = async () => (await orders.getOrder()) as never;

beforeEach(() => {
  db.query.mockReset();
  db.queryOne.mockReset();
  orders.refundOrder.mockClear();
  restock.restockSoldGoods.mockReset();
  restock.restockSoldGoods.mockResolvedValue({ restocked: [], held_back: 0 });
});

describe("units already returned", () => {
  // The mock honours a status filter in the SQL, so leaving closed rows out of the query shows up here.
  const existing = (row: { status: string } & Record<string, unknown>) => db.query.mockImplementation(async (sql: string) => (/FROM return_requests/.test(sql) && !(/NOT IN \([^)]*'closed'/.test(sql) && row.status === "closed") ? [ret(row)] : []));

  it.each([
    ["closed after a refund", { status: "closed", refund_minor: 5000 }],
    ["closed by an exchange", { status: "closed", resolution: "exchange", notes: "Exchange: replacement to be sent" }],
  ])("a return %s still counts", async (_n, row) => {
    existing(row);
    await expect(normalizeReturnLines("org1", await order(), mug)).rejects.toThrow(/at most 1/);
  });

  it("a return closed without being settled frees its units", async () => {
    existing({ status: "closed" });
    await expect(normalizeReturnLines("org1", await order(), mug)).resolves.toHaveLength(1);
  });
});

describe("refund after store credit", () => {
  it("never gives back more than was paid, counting gift card credit", async () => {
    db.queryOne.mockImplementation(async (sql: string) => (/FROM return_requests/.test(sql) ? ret() : { number: "ORD-1" }));
    db.query.mockImplementation(async (sql: string) => (/^UPDATE return_requests/.test(sql) ? [{ id: "r1" }] : []));
    // Store credit given earlier is recorded against the payment, like money paid back.
    vi.mocked(listPayments).mockResolvedValueOnce([{ status: "succeeded", amount_minor: 10000, refunded_minor: 8000 }] as never);
    await refundReturn("org1", "r1", { amount_minor: 10000 });
    expect(orders.refundOrder).toHaveBeenCalledWith("org1", expect.anything(), expect.objectContaining({ amount_minor: 2000 }));
  });
});

describe("receiving a return", () => {
  it("says on the return when the goods could not be put back into stock", async () => {
    let status = "approved";
    db.queryOne.mockImplementation(async (sql: string) => (/FROM return_requests/.test(sql) ? ret({ status }) : { number: "ORD-1" }));
    const notes: unknown[] = [];
    db.query.mockImplementation(async (sql: string, values: unknown[] = []) => {
      if (/^UPDATE return_requests/.test(sql)) {
        status = String(values[3]);
        if (/notes = /.test(sql)) notes.push(values[4]);
        return [{ id: "r1" }];
      }
      return [];
    });
    restock.restockSoldGoods.mockRejectedValue(new Error("no stock table"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await markReturnReceived("org1", "r1", { restock: true });
    expect(notes).toEqual(["Restock failed: adjust the stock by hand"]);
  });
});
