import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Abandoned online checkouts: unpaid shop orders older than the shop's hold time are cancelled exactly once, the
 * reservation released and the invoice voided; paid orders and orders with money in flight are never touched.
 */
const db = vi.hoisted(() => ({
  query: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown[]>>(async () => []),
  queryOne: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown>>(async () => null),
  withRetry: vi.fn(async <T,>(fn: () => Promise<T>) => fn()),
}));
vi.mock("@/lib/dsql", () => db);
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/table-exists", () => ({ tableExists: vi.fn(async () => true) }));
const orders = vi.hoisted(() => ({
  finishUnpaidCancel: vi.fn(async () => 1),
  getOrder: vi.fn(async (_d: string, id: string) => ({ id, number: `ORD-${id}`, invoice_id: `inv-${id}`, contact_id: null, customer_email: "a@x.test" })),
}));
vi.mock("@/lib/storefront/orders", () => orders);
const charges = vi.hoisted(() => ({ unsettledCharge: vi.fn(async () => false) }));
vi.mock("@/lib/payments/charges", () => charges);

import { holdCutoff, sweepAbandonedOrders } from "@/lib/storefront/abandoned-orders";
import { ORDER_HOLD, parseExtra } from "@/lib/storefront/settings";

const NOW = Date.parse("2026-12-21T12:00:00Z");

describe("hold time", () => {
  it("defaults to an hour and is owner-editable between 15 minutes and 7 days", () => {
    expect(parseExtra(null).order_hold_minutes).toBe(60);
    expect(parseExtra(JSON.stringify({ order_hold_minutes: 240 })).order_hold_minutes).toBe(240);
    expect(parseExtra(JSON.stringify({ order_hold_minutes: 5 })).order_hold_minutes).toBe(ORDER_HOLD.default);
    expect(parseExtra(JSON.stringify({ order_hold_minutes: 99999 })).order_hold_minutes).toBe(ORDER_HOLD.default);
    expect(parseExtra(JSON.stringify({ order_hold_minutes: 1.5 })).order_hold_minutes).toBe(ORDER_HOLD.default);
  });
  it("the cut-off is now minus the hold", () => {
    expect(holdCutoff(NOW, 90).toISOString()).toBe("2026-12-21T10:30:00.000Z");
    expect(holdCutoff(NOW, 1).toISOString()).toBe(holdCutoff(NOW, ORDER_HOLD.default).toISOString());
  });
});

describe("sweepAbandonedOrders", () => {
  beforeEach(() => {
    db.query.mockReset();
    db.queryOne.mockReset();
    orders.finishUnpaidCancel.mockClear();
    charges.unsettledCharge.mockReset();
    charges.unsettledCharge.mockResolvedValue(false);
  });

  function wire(opts: { claimWins?: boolean; paidRows?: number } = {}) {
    db.query.mockImplementation(async (sql: string) => {
      if (/FROM orders WHERE auto_expire IS TRUE AND status = 'pending_payment' AND channel IS NULL/.test(sql)) return [{ user_id: "org1", oldest: "2026-12-21T09:00:00Z" }];
      if (/FROM orders WHERE user_id = \$1 AND auto_expire IS TRUE AND status = 'pending_payment'/.test(sql)) return [{ id: "o1", invoice_id: "inv-o1" }];
      if (/UPDATE orders SET status = 'cancelled'/.test(sql)) return opts.claimWins === false ? [] : [{ id: "o1" }];
      return [];
    });
    db.queryOne.mockImplementation(async (sql: string) => {
      if (/FROM storefronts/.test(sql)) return { settings: JSON.stringify({ order_hold_minutes: 30 }) };
      if (/FROM invoice_payments/.test(sql)) return { n: opts.paidRows ?? 0 };
      return null;
    });
  }

  it("cancels an unpaid order past its hold, releases it and emits once", async () => {
    wire();
    const r = await sweepAbandonedOrders({ now: NOW });
    expect(r).toEqual({ cancelled: 1, skipped: 0 });
    expect(orders.finishUnpaidCancel).toHaveBeenCalledTimes(1);
    const claim = db.query.mock.calls.find((c) => /UPDATE orders SET status = 'cancelled'/.test(String(c[0])));
    expect(String(claim?.[0])).toMatch(/status = 'pending_payment' AND channel IS NULL AND created_at < \$3 AND NOT EXISTS/);
    // The shop's own 30 minute hold is the cut-off used in the claim.
    expect(claim?.[1]?.[2]).toBe("2026-12-21T11:30:00.000Z");
  });

  it("two sweeps at once: the loser's claim returns no row and it does nothing", async () => {
    wire({ claimWins: false });
    const r = await sweepAbandonedOrders({ now: NOW });
    expect(r.cancelled).toBe(0);
    expect(orders.finishUnpaidCancel).not.toHaveBeenCalled();
  });

  it("an order whose invoice has a settled card payment is left alone", async () => {
    wire({ paidRows: 1 });
    const r = await sweepAbandonedOrders({ now: NOW });
    expect(r).toEqual({ cancelled: 0, skipped: 1 });
    expect(db.query.mock.calls.some((c) => /UPDATE orders SET status = 'cancelled'/.test(String(c[0])))).toBe(false);
  });

  it("an order with a charge of unknown outcome is left alone", async () => {
    wire();
    charges.unsettledCharge.mockResolvedValue(true);
    const r = await sweepAbandonedOrders({ now: NOW });
    expect(r).toEqual({ cancelled: 0, skipped: 1 });
    expect(orders.finishUnpaidCancel).not.toHaveBeenCalled();
  });

  it("the claim itself refuses an order whose invoice got a settled payment after the check (webhook race)", async () => {
    wire();
    await sweepAbandonedOrders({ now: NOW });
    const claim = String(db.query.mock.calls.find((c) => /UPDATE orders SET status = 'cancelled'/.test(String(c[0])))?.[0]);
    // Same statement: no succeeded, non-gift-card payment on the order's invoice.
    expect(claim).toMatch(/NOT EXISTS \(SELECT 1 FROM invoice_payments pay WHERE pay\.invoice_id = orders\.invoice_id AND pay\.status = 'succeeded' AND COALESCE\(pay\.provider, ''\) <> 'gift_card'\)/);
  });

  it("fails closed: if the payments cannot be read the order is left for the next tick, not cancelled", async () => {
    wire();
    db.queryOne.mockImplementation(async (sql: string) => {
      if (/FROM storefronts/.test(sql)) return { settings: JSON.stringify({ order_hold_minutes: 30 }) };
      if (/FROM invoice_payments/.test(sql)) throw new Error("connection reset");
      return null;
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await sweepAbandonedOrders({ now: NOW });
    expect(r).toEqual({ cancelled: 0, skipped: 1 });
    expect(orders.finishUnpaidCancel).not.toHaveBeenCalled();
    expect(db.query.mock.calls.some((c) => /UPDATE orders SET status = 'cancelled'/.test(String(c[0])))).toBe(false);
  });

  it("only looks at shop orders: no sales channel (tickets and till sales are excluded)", async () => {
    wire();
    await sweepAbandonedOrders({ now: NOW });
    for (const c of db.query.mock.calls) if (/FROM orders/.test(String(c[0]))) expect(String(c[0])).toMatch(/channel IS NULL/);
  });
});
