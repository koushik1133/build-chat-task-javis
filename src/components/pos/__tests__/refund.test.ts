import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canRefund, canVoid, giveBack, refundPreview, type RefundableSale } from "../refund";

const line = (over: Record<string, unknown> = {}) => ({ qty: 3, refunded_qty: 0, total_minor: 1000, tax_minor: 0, ...over });
const sale = (over: Record<string, unknown> = {}) =>
  ({ status: "completed", session_id: "s1", total_minor: 1700, refunded_minor: 0, items: [line(), line({ qty: 1, total_minor: 500 })], payments: [{ id: "a", method: "cash", amount_minor: 1000, refunded_minor: 0 }, { id: "b", method: "external", amount_minor: 700, refunded_minor: 0 }], ...over }) as unknown as RefundableSale;

describe("till refunds", () => {
  it("shows the server's amount for part of a sale, non-cash first", () => {
    expect(refundPreview(sale(), [1, 0])).toEqual({ lines: [{ line: 0, qty: 1 }], amount_minor: 333, tenders: [{ method: "external", amount_minor: 333 }] });
  });

  it("gives back the tip too when everything comes back", () => {
    expect(refundPreview(sale(), [3, 1])).toMatchObject({ amount_minor: 1700, tenders: [{ method: "external", amount_minor: 700 }, { method: "cash", amount_minor: 1000 }] });
  });

  it("never offers more than is left, and nothing when nothing is chosen", () => {
    const part = sale({ status: "partially_refunded", refunded_minor: 666, items: [line({ refunded_qty: 2 }), line({ qty: 1, total_minor: 500 })], payments: [{ id: "a", method: "cash", amount_minor: 1700, refunded_minor: 666 }] });
    expect(refundPreview(part, [3, 0])).toMatchObject({ lines: [{ line: 0, qty: 1 }], amount_minor: 334 });
    expect(refundPreview(part, [])).toBeNull();
  });

  it("leaves gift cards out", () => {
    const g = sale({ items: [line({ gift_card: true })] });
    expect(canRefund(g)).toBe(false);
    expect(canVoid(g, "s1")).toBe(false);
    expect(refundPreview(g, [1])).toBeNull();
  });

  it("voids only a whole sale of the open session", () => {
    expect(canVoid(sale(), "s1")).toBe(true);
    expect(canVoid(sale(), "s2")).toBe(false);
    expect(canVoid(sale({ session_id: null }), null)).toBe(false);
    expect(canVoid(sale({ status: "partially_refunded", refunded_minor: 1 }), "s1")).toBe(false);
    expect(canRefund(sale({ status: "voided" }))).toBe(false);
  });
});

describe("what the cashier does with the money", () => {
  it("takes cash from the drawer it is booked against, which is the till that made the sale", () => {
    const cash = [{ method: "cash", amount_minor: 500 }, { method: "external", amount_minor: 0 }];
    expect(giveBack(cash, "USD", true)).toEqual(["Give back $5.00 in cash from the drawer."]);
    expect(giveBack(cash, "USD", false)).toEqual(["This sale was made on another till. Take $5.00 in cash from that till's drawer, not this one."]);
  });

  it("reminds them that a card terminal refund is separate", () => {
    expect(giveBack([{ method: "external", amount_minor: 700 }], "USD", true)).toEqual(["Refund $7.00 on the card terminal too."]);
  });
});

/** Screens cannot be rendered in a unit test here, so these read the source for behaviour that was once wrong. */
describe("till screen", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), "src/components/pos", p), "utf8");

  it("fits the app frame, which does not scroll, so Charge and every product can be reached", () => {
    const src = read("pos-terminal.tsx");
    expect(src).not.toContain("min-h-[calc(100dvh");
    expect(src).toContain('className="flex h-full min-h-0 flex-col"');
    expect(src).toContain("grid-rows-[minmax(0,1fr)]");
  });

  it("opens past sales, and a second tap cannot send a refund or void again", () => {
    expect(read("pos-terminal.tsx")).toContain("<SalesDialog");
    const src = read("sales-dialog.tsx");
    expect(src).toContain("if (working.current) return;");
    expect(src.match(/once\(/g)?.length).toBe(3);
  });
});
