import { beforeEach, describe, expect, it, vi } from "vitest";

/** Voids and refunds whose request died are finished by the sweep, and work that failed stays recorded until it is done. */
const db = vi.hoisted(() => ({
  isUndefinedColumn: (e: unknown) => (e as { code?: string })?.code === "42703",
  query: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown[]>>(async () => []),
  queryOne: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown>>(async () => null),
  withRetry: vi.fn(async <T,>(fn: () => Promise<T>) => fn()),
  transaction: vi.fn(),
}));
vi.mock("@/lib/dsql", () => db);
const stock = vi.hoisted(() => ({ receiveOnce: vi.fn(async (..._a: unknown[]) => "received"), adjustStock: vi.fn(), isInsufficientStock: () => false, resolveLocation: vi.fn(), consumeForOrder: vi.fn(), releaseForOrder: vi.fn() }));
vi.mock("@/lib/inventory/stock", () => stock);
const cards = vi.hoisted(() => ({ returnToCard: vi.fn(async (..._a: unknown[]) => ({ ledgerId: "led1", replacement: null })) }));
vi.mock("@/lib/engagement/giftcards", () => cards);
const discounts = vi.hoisted(() => ({ returnOrderDiscounts: vi.fn(async () => undefined) }));
vi.mock("@/lib/engagement/discounts", () => discounts);
const loyalty = vi.hoisted(() => ({ takeBackPoints: vi.fn(async (..._a: unknown[]) => undefined) }));
vi.mock("@/lib/engagement/loyalty", () => loyalty);
const team = vi.hoisted(() => ({ notifyTeam: vi.fn(async () => undefined) }));
vi.mock("@/lib/payments/notify", () => team);
const bus = vi.hoisted(() => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/events/bus", () => bus);

import { recoverStaleVoids, settleOpenRefunds } from "@/lib/pos/sales";

const lines = [{ product_id: "p1", name: "Mug", qty: 3, stock_consumed: 2, location_id: "l1" }, { product_id: "kit", name: "Kit", qty: 1, stock_consumed: 0, location_id: "l1", kit: [{ product_id: "p2", qty: 4 }] }];
let sale: Record<string, unknown>;
let refund: { items: string; tenders: string };
let tries: number;
let orderCancelled: boolean;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  tries = 1;
  orderCancelled = false;
  sale = { id: "s1", number: "POS-1", status: "voided", order_id: "o1", contact_id: "c1", items: JSON.stringify(lines), discounts: JSON.stringify({ earned_points: 30 }), total_minor: 3000, currency: "USD", created_at: "2026-01-01", void_work: JSON.stringify({ actor: "u1", reason: "Oops" }) };
  refund = {
    items: JSON.stringify([{ line: 0, qty: 2, amount_minor: 2000, restocked: 0, stock: { units: 2, moves: [{ product_id: "p1", qty: 2, location_id: "l1" }] } }]),
    tenders: JSON.stringify([{ payment_id: "pay1", method: "gift_card", amount_minor: 2000, ref: null }, { payment_id: "pay2", method: "cash", amount_minor: 1000, ref: null }]),
  };
  db.queryOne.mockImplementation(async (sql) => {
    if (/SET void_tried_at = NOW\(\)/.test(sql)) return { void_tries: tries };
    if (/SET settle_tried_at = NOW\(\)/.test(sql)) return { settle_tries: tries };
    if (/FROM pos_sales/.test(sql)) return sale;
    if (/FROM pos_refunds/.test(sql)) return { ...refund };
    return null;
  });
  db.query.mockImplementation(async (sql, v = []) => {
    if (/^SELECT id, user_id FROM pos_sales/.test(sql)) return [{ id: "s1", user_id: "org" }];
    if (/^SELECT id, user_id, sale_id FROM pos_refunds/.test(sql)) return [{ id: "r1", user_id: "org", sale_id: "s1" }];
    if (/FROM pos_payments/.test(sql)) return [{ id: "pay1", method: "gift_card", amount_minor: 2000, change_minor: 0, refunded_minor: 0, provider: "gift_card", provider_ref: "card1", status: "succeeded", created_at: "2026-01-01" }];
    if (/^UPDATE orders/.test(sql)) return orderCancelled ? [] : ((orderCancelled = true), [{ id: "o1" }]);
    if (/^UPDATE pos_refunds SET tenders/.test(sql)) {
      if (refund.tenders !== v[4] || refund.items !== v[5]) return [];
      refund = { tenders: v[2] as string, items: v[3] as string };
      return [{ id: "r1" }];
    }
    return [];
  });
});
const cleared = () => db.query.mock.calls.some((c) => /void_work = NULL/.test(c[0]));

describe("recoverStaleVoids", () => {
  it("finishes every part under a fixed name, then takes the work off the sale", async () => {
    expect(await recoverStaleVoids()).toBe(1);
    expect(stock.receiveOnce.mock.calls.map((c) => c.slice(1, 5))).toEqual([["pos_void:s1:0:p", "p1", 2, "l1"], ["pos_void:s1:1:k0", "p2", 4, "l1"]]);
    expect(cards.returnToCard.mock.calls[0].slice(1, 4)).toEqual(["card1", 2000, { refKind: "pos_refund", refId: "s1:pay1:void" }]);
    expect(loyalty.takeBackPoints.mock.calls[0].slice(1, 4)).toEqual(["c1", 30, { refKind: "pos_void", refId: "s1" }]);
    expect(cleared()).toBe(true);
    await recoverStaleVoids();
    expect(bus.emitEvent).toHaveBeenCalledTimes(1); // the order was already cancelled the second time
  });

  it.each([
    ["stock", () => stock.receiveOnce.mockRejectedValueOnce(new Error("down"))],
    ["vouchers", () => discounts.returnOrderDiscounts.mockRejectedValueOnce(new Error("down"))],
    ["points", () => loyalty.takeBackPoints.mockRejectedValueOnce(new Error("down"))],
    ["money", () => cards.returnToCard.mockRejectedValueOnce(new Error("down"))],
  ])("when %s fails the rest still happens and the work stays", async (_what, fail) => {
    fail();
    expect(await recoverStaleVoids()).toBe(0);
    expect(cleared()).toBe(false);
    expect(stock.receiveOnce).toHaveBeenCalledTimes(2);
    expect(loyalty.takeBackPoints).toHaveBeenCalledTimes(1);
    expect(orderCancelled).toBe(true);
    expect(team.notifyTeam).not.toHaveBeenCalled();
  });

  it("tells the team once when it keeps failing", async () => {
    stock.receiveOnce.mockRejectedValue(new Error("down"));
    for (tries = 1; tries <= 8; tries++) await recoverStaleVoids();
    stock.receiveOnce.mockResolvedValue("received");
    expect(team.notifyTeam).toHaveBeenCalledTimes(1);
  });

  it("does nothing before the columns exist", async () => {
    db.query.mockRejectedValue(Object.assign(new Error("no column"), { code: "42703" }));
    expect(await recoverStaleVoids()).toBe(0);
    expect(await settleOpenRefunds()).toBe(0);
  });
});

describe("settleOpenRefunds", () => {
  it("gives the money back and restocks, and records both", async () => {
    expect(await settleOpenRefunds()).toBe(1);
    expect(stock.receiveOnce.mock.calls[0].slice(1, 5)).toEqual(["pos_refund:r1:0:0", "p1", 2, "l1"]);
    expect(JSON.parse(refund.items)).toEqual([{ line: 0, qty: 2, amount_minor: 2000, restocked: 2 }]);
    expect(JSON.parse(refund.tenders).map((t: { ref: string | null }) => t.ref)).toEqual(["led1", null]);
  });

  it("a restock that fails stays on the refund, and the next try does it", async () => {
    stock.receiveOnce.mockRejectedValueOnce(new Error("down"));
    expect(await settleOpenRefunds()).toBe(0);
    expect(refund.items).toContain('"stock":');
    expect(refund.tenders).toContain('"ref":"led1"');
    expect(await settleOpenRefunds()).toBe(1);
    expect(JSON.parse(refund.items)[0].restocked).toBe(2);
    expect(cards.returnToCard).toHaveBeenCalledTimes(1);
  });

  it("a product deleted since has no shelf to go back to, which ends the matter", async () => {
    stock.receiveOnce.mockResolvedValueOnce("gone");
    expect(await settleOpenRefunds()).toBe(1);
    expect(JSON.parse(refund.items)[0]).toMatchObject({ restocked: 0 });
  });

  it("keeps what another request recorded in the meantime", async () => {
    cards.returnToCard.mockImplementationOnce(async () => {
      refund = { ...refund, tenders: refund.tenders.replace('"ref":null', '"ref":"led-other"') };
      return { ledgerId: "led1", replacement: null };
    });
    expect(await settleOpenRefunds()).toBe(1);
    expect(refund.tenders).toContain("led-other");
  });

  it("looks only for money the app itself gives back, in the way refunds are stored", async () => {
    await settleOpenRefunds();
    const sql = db.query.mock.calls.find((c) => /^SELECT id, user_id, sale_id/.test(c[0]))?.[0] ?? "";
    const re = new RegExp(/tenders ~ '([^']+)'/.exec(sql)?.[1] ?? "x^");
    const stored = (method: string, ref: string | null) => JSON.stringify({ ...{ payment_id: "p", method, amount_minor: 5 }, ref });
    expect(re.test(`[${stored("gift_card", null)}]`)).toBe(true);
    expect(re.test(`[${stored("gift_card", "led1")},${stored("cash", null)},${stored("external", null)}]`)).toBe(false);
  });
});
