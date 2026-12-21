import { describe, expect, it } from "vitest";
import { planGiftCards } from "@/lib/pos/giftcards";
import type { PricedLine } from "@/lib/pos/cart";

const line = (over: Partial<PricedLine> = {}): PricedLine => ({
  product_id: "gc", name: "Gift card", qty: 1, unit_minor: 5000, list_unit_minor: 5000, overridden: false, gross_minor: 5000, line_discount_minor: 0, cart_discount_minor: 0, extra_discount_minor: 0,
  net_minor: 5000, tax_minor: 0, total_minor: 5000, tax_rate_bp: 0, tax_rate_id: null, tax_rate_ids: null, note: null, ...over,
});
const isGift = (id: string | null) => id === "gc";

describe("gift cards sold at the till", () => {
  it("one card per unit, worth what was paid for each", () => {
    const p = planGiftCards([line({ qty: 3, gross_minor: 15000, net_minor: 15000, total_minor: 15000 }), line({ product_id: "mug", name: "Mug", qty: 2 })], isGift);
    expect(p).toEqual({ ok: true, units: [{ line: 0, units: 3, face_minor: 5000 }] });
  });
  it("an ordinary cart issues nothing", () => {
    expect(planGiftCards([line({ product_id: "mug" })], isGift)).toEqual({ ok: true, units: [] });
  });
  it("refuses a discount: the card would be worth more than was paid", () => {
    expect(planGiftCards([line({ cart_discount_minor: 500, net_minor: 4500 })], isGift)).toMatchObject({ ok: false, code: "gift_card_discount" });
    expect(planGiftCards([line({ extra_discount_minor: 1 })], isGift)).toMatchObject({ ok: false, code: "gift_card_discount" });
  });
  it("refuses tax on a card, fractional units, a zero price and absurd quantities", () => {
    expect(planGiftCards([line({ tax_minor: 100 })], isGift)).toMatchObject({ ok: false, code: "gift_card_tax" });
    expect(planGiftCards([line({ qty: 1.5 })], isGift)).toMatchObject({ ok: false, code: "gift_card_quantity" });
    expect(planGiftCards([line({ net_minor: 0, gross_minor: 0, total_minor: 0 })], isGift)).toMatchObject({ ok: false, code: "gift_card_amount" });
    expect(planGiftCards([line({ qty: 21, gross_minor: 105000, net_minor: 105000 })], isGift)).toMatchObject({ ok: false, code: "gift_card_quantity" });
  });
});
