import { describe, expect, it } from "vitest";
import {
  bucketsBetween, coursesToFire, currentPrice, daySlots, DEFAULT_SETTINGS, depositFor, equalParts, fitSeatings, foodCostPct, lineTotal, MenuError, nextCourse, nextPart, parseSettings,
  priceMenuItem, quoteWait, refundable, resolveModifiers, ticketAge, toSaleLines, turnMinutes, windowOpen, type HappyHour, type ModifierGroup, type PriceableItem,
} from "../pure";

const item: PriceableItem = { id: "i", section_id: "s", product_id: "p", name: "Burger", base_minor: 1200, happy_price_minor: null, group_ids: ["cook", "extra"], sold_out: false };
const groups = new Map<string, ModifierGroup>([
  ["cook", { id: "cook", name: "Cooking", required: true, min_choices: 1, max_choices: 1, options: [{ id: "rare", name: "Rare", price_minor: 0 }, { id: "well", name: "Well done", price_minor: 0 }] }],
  ["extra", { id: "extra", name: "Extras", required: false, min_choices: 0, max_choices: 2, options: [{ id: "cheese", name: "Cheese", price_minor: 150, product_id: "chz" }, { id: "nobun", name: "No bun", price_minor: -50 }, { id: "egg", name: "Egg", price_minor: 100, sold_out: true }] }],
]);
const hour: HappyHour = { id: "h", name: "Early", days: [1], start_min: 960, end_min: 1080, percent_off: 25, section_ids: ["s"], active: true };

describe("windows", () => {
  it("opens on its days and times, past midnight too", () => {
    expect(windowOpen({ days: [5], start_min: 1200, end_min: 120 }, 5, 1300)).toBe(true);
    expect(windowOpen({ days: [5], start_min: 1200, end_min: 120 }, 6, 60)).toBe(true);
    expect(windowOpen({ days: [5], start_min: 1200, end_min: 120 }, 6, 130)).toBe(false);
    expect(windowOpen({ days: [5], start_min: 600, end_min: 700 }, 5, 700)).toBe(false);
  });
});

describe("menu prices", () => {
  it("adds option prices, keeps stocked options on their own product", () => {
    const p = priceMenuItem(item, groups, ["rare", "cheese", "nobun"], [], 1, 1000);
    expect(p).toMatchObject({ list_minor: 1200, unit_minor: 1150, total_minor: 1300, happy: null });
    const lines = toSaleLines([{ product_id: "p", name: "Burger", qty: 2, unit_minor: p.unit_minor, modifiers: p.modifiers, note: "No salt" }]);
    expect(lines).toEqual([{ product_id: "p", qty: 2, override_minor: 1150, note: "Rare; No bun; No salt" }, { product_id: "chz", qty: 2, override_minor: 150, note: "Burger: Cheese" }]);
    expect(lineTotal({ qty: 2, unit_minor: 1150, modifiers: p.modifiers })).toBe(2600);
  });
  it("enforces required, minimum, maximum, sold out and unknown options", () => {
    const code = (ids: string[]): string => {
      try {
        resolveModifiers(item, groups, ids);
        return "ok";
      } catch (e) {
        return (e as MenuError).code;
      }
    };
    expect(code([])).toBe("modifier_required");
    expect(code(["rare", "well"])).toBe("modifier_max");
    expect(code(["rare", "egg"])).toBe("sold_out");
    expect(code(["rare", "ghost"])).toBe("modifier_unknown");
    expect(code(["rare", "rare"])).toBe("modifier_unknown");
    expect(code(["rare"])).toBe("ok");
  });
  it("uses the happy hour price only inside the window and never raises a price", () => {
    expect(currentPrice(item, [hour], 1, 1000)).toEqual({ price_minor: 900, happy: "Early" });
    expect(currentPrice(item, [hour], 1, 1100).price_minor).toBe(1200);
    expect(currentPrice({ ...item, happy_price_minor: 700 }, [hour], 1, 1000).price_minor).toBe(700);
    expect(currentPrice({ ...item, happy_price_minor: 5000 }, [hour], 1, 1000)).toEqual({ price_minor: 1200, happy: null });
    expect(currentPrice({ ...item, section_id: "other" }, [hour], 1, 1000).price_minor).toBe(1200);
  });
  it("refuses a sold out item", () => {
    expect(() => priceMenuItem({ ...item, sold_out: true }, groups, ["rare"], [], 1, 0)).toThrow(MenuError);
  });
});

describe("seating", () => {
  it("covers the whole stay in 15 minute buckets", () => {
    const from = new Date("2026-05-01T18:00:00Z");
    expect(bucketsBetween(from, new Date("2026-05-01T19:30:00Z"))).toHaveLength(6);
    expect(bucketsBetween(new Date("2026-05-01T18:07:00Z"), new Date("2026-05-01T18:20:00Z"))).toHaveLength(2);
  });
  it("picks turn time by party and prefers the tightest single table", () => {
    expect(turnMinutes(DEFAULT_SETTINGS.turn_times, 2)).toBe(90);
    expect(turnMinutes(DEFAULT_SETTINGS.turn_times, 30)).toBe(120);
    const fit = fitSeatings(
      [
        { table_ids: ["a", "b"], seats: 4, min_party: 3, online: true },
        { table_ids: ["c"], seats: 6, min_party: 1, online: true },
        { table_ids: ["d"], seats: 4, min_party: 1, online: false },
      ],
      4,
      true
    );
    expect(fit.map((s) => s.table_ids.join())).toEqual(["c", "a,b"]);
  });
  it("lists slots in the restaurant's own time zone", () => {
    const slots = daySlots("2026-07-01", [{ name: "Dinner", days: [3], start_min: 1080, end_min: 1140 }], 30, "Europe/London");
    expect(slots.map((s) => s.toISOString())).toEqual(["2026-07-01T17:00:00.000Z", "2026-07-01T17:30:00.000Z", "2026-07-01T18:00:00.000Z"]);
    expect(daySlots("2026-07-02", [{ name: "Dinner", days: [3], start_min: 1080, end_min: 1140 }], 30, "Europe/London")).toEqual([]);
    expect(daySlots("nope", [], 30, "UTC")).toEqual([]);
  });
  it("quotes walk-ins behind the parties already waiting", () => {
    expect(quoteWait(1, [30], 0)).toBe(0);
    expect(quoteWait(1, [33], 1)).toBe(35);
    expect(quoteWait(0, [10, 20], 2)).toBe(70);
    expect(quoteWait(0, [], 0)).toBe(60);
  });
});

describe("bills, deposits and kitchen", () => {
  it("splits evenly to the cent", () => {
    expect(equalParts(1000, 3)).toEqual([334, 333, 333]);
    expect(nextPart(1000, 3, [334])).toBe(333);
    expect(nextPart(1000, 3, [334, 333, 333])).toBe(0);
  });
  it("asks for deposits only from the party size set", () => {
    const s = { deposit_mode: "per_guest" as const, deposit_minor: 500, deposit_min_party: 4 };
    expect(depositFor(s, 3)).toBe(0);
    expect(depositFor(s, 4)).toBe(2000);
    expect(depositFor({ ...s, deposit_mode: "flat" }, 6)).toBe(500);
    expect(refundable(new Date("2026-05-02T18:00:00Z"), new Date("2026-05-01T18:00:00Z"), 24)).toBe(true);
    expect(refundable(new Date("2026-05-02T17:59:00Z"), new Date("2026-05-01T18:00:00Z"), 24)).toBe(false);
  });
  it("ages tickets and fires courses in order", () => {
    const now = new Date("2026-05-01T18:20:00Z");
    expect(ticketAge("2026-05-01T18:15:00Z", now, 8, 15)).toEqual({ minutes: 5, age: "fresh" });
    expect(ticketAge("2026-05-01T18:10:00Z", now, 8, 15).age).toBe("warn");
    expect(ticketAge("2026-05-01T18:00:00Z", now, 8, 15).age).toBe("late");
    expect(coursesToFire([1, 2, 3], [])).toEqual([1]);
    expect(coursesToFire([1, 2, 3], [2])).toEqual([1, 2]);
    expect(nextCourse([3, 2])).toBe(2);
    expect(nextCourse([])).toBeNull();
  });
  it("keeps valid settings and drops bad ones", () => {
    const s = parseSettings(JSON.stringify({ online: true, slot_minutes: 7, pacing_covers: 20, junk: 1 }));
    expect(s.online).toBe(true);
    expect(s.slot_minutes).toBe(30);
    expect(s.pacing_covers).toBe(20);
    expect(parseSettings("not json")).toEqual(DEFAULT_SETTINGS);
    expect(foodCostPct(300, 1000)).toBe(30);
    expect(foodCostPct(300, 0)).toBeNull();
  });
});
