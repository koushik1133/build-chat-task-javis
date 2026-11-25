import { describe, expect, it } from "vitest";
import {
  attendeesCsv,
  attendeeTag,
  buildEventIcs,
  CODE_ALPHABET,
  csvCell,
  dailySeries,
  EventInputSchema,
  formatTicketCode,
  HoldRequestSchema,
  makeTicketCode,
  missingAnswers,
  normaliseTicketCode,
  priceSelection,
  resolveAvailability,
  seatHolders,
  slugify,
  sparklinePoints,
  type TicketDTO,
  type TicketTypeDTO,
} from "../pure";

const NOW = new Date("2026-06-01T12:00:00Z");

function tt(p: Partial<TicketTypeDTO> & { id: string }): TicketTypeDTO {
  return {
    event_id: "e1", name: p.id, description: null, pricing: "fixed", price_minor: 1000, min_price_minor: null, currency: "USD", tax_rate_id: null, quantity: 100, remaining: 100, sold: 0,
    sales_start: null, sales_end: null, min_per_order: 1, max_per_order: 10, hidden: false, has_access_code: false, tier_group: null, tier_rank: 0, sort: 0, active: true, created_at: NOW.toISOString(),
    ...p,
  };
}

describe("early-bird tiers", () => {
  const early = tt({ id: "early", tier_group: "ga", tier_rank: 0, remaining: 5, sales_end: "2026-06-10T00:00:00Z" });
  const regular = tt({ id: "regular", tier_group: "ga", tier_rank: 1, price_minor: 2000 });
  const late = tt({ id: "late", tier_group: "ga", tier_rank: 2, price_minor: 3000 });
  const vip = tt({ id: "vip", price_minor: 9000 });

  it("offers only the lowest open tier of a group; ungrouped types are independent", () => {
    const a = resolveAvailability([early, regular, late, vip], { now: NOW });
    expect(a.get("early")?.state).toBe("on_sale");
    expect(a.get("regular")?.state).toBe("upcoming_tier");
    expect(a.get("late")?.purchasable).toBe(false);
    expect(a.get("vip")?.purchasable).toBe(true);
  });
  it("switches to the next tier when the early tier sells out", () => {
    const a = resolveAvailability([{ ...early, remaining: 0 }, regular, late], { now: NOW });
    expect(a.get("early")?.state).toBe("sold_out");
    expect(a.get("regular")?.state).toBe("on_sale");
    expect(a.get("late")?.state).toBe("upcoming_tier");
  });
  it("switches when the early-bird window ends", () => {
    const a = resolveAvailability([early, regular], { now: new Date("2026-06-10T00:00:01Z") });
    expect(a.get("early")?.state).toBe("ended");
    expect(a.get("regular")?.state).toBe("on_sale");
  });
  it("a tier that has not started yet blocks later tiers (no skipping ahead)", () => {
    const future = { ...early, sales_start: "2026-06-05T00:00:00Z" };
    const a = resolveAvailability([future, regular], { now: NOW });
    expect(a.get("early")?.state).toBe("not_started");
    expect(a.get("regular")?.state).toBe("upcoming_tier");
  });
  it("event capacity caps every type and sells the event out", () => {
    const a = resolveAvailability([vip, regular], { now: NOW, eventRemaining: 3 });
    expect(a.get("vip")?.remaining).toBe(3);
    const b = resolveAvailability([vip], { now: NOW, eventRemaining: 0 });
    expect(b.get("vip")?.state).toBe("sold_out");
    const c = resolveAvailability([vip], { now: NOW, eventOpen: false });
    expect(c.get("vip")?.purchasable).toBe(false);
  });
});

describe("priceSelection", () => {
  const ga = tt({ id: "ga", min_per_order: 2, max_per_order: 4, remaining: 3 });
  const pwyw = tt({ id: "pwyw", pricing: "pwyw", price_minor: 1500, min_price_minor: 500 });
  const secret = tt({ id: "secret", hidden: true, has_access_code: true });
  const types = [ga, pwyw, secret];
  const avail = resolveAvailability(types, { now: NOW });

  it("enforces min and max per order", () => {
    expect(priceSelection([{ ticket_type_id: "ga", qty: 1 }], types, avail).problems[0].code).toBe("min_per_order");
    expect(priceSelection([{ ticket_type_id: "ga", qty: 5 }], types, avail).problems[0].code).toBe("max_per_order");
    const ok = priceSelection([{ ticket_type_id: "ga", qty: 3 }], types, avail);
    expect(ok.problems).toEqual([]);
    expect(ok.seats).toBe(3);
    expect(ok.lines[0]).toMatchObject({ qty: 3, unit_minor: 1000 });
  });
  it("cannot take more than remain", () => {
    const tight = resolveAvailability([{ ...ga, remaining: 2, min_per_order: 1 }], { now: NOW });
    expect(priceSelection([{ ticket_type_id: "ga", qty: 3 }], [{ ...ga, min_per_order: 1 }], tight).problems[0]).toMatchObject({ code: "sold_out", message: "Only 2 × ga left" });
  });
  it("pay what you want: default suggested amount, floor enforced", () => {
    expect(priceSelection([{ ticket_type_id: "pwyw", qty: 1 }], types, avail).lines[0].unit_minor).toBe(1500);
    expect(priceSelection([{ ticket_type_id: "pwyw", qty: 1, amount_minor: 2500 }], types, avail).lines[0].unit_minor).toBe(2500);
    expect(priceSelection([{ ticket_type_id: "pwyw", qty: 1, amount_minor: 100 }], types, avail).problems[0].code).toBe("below_minimum");
  });
  it("hidden types need an unlocking code; unknown and duplicate lines are rejected", () => {
    expect(priceSelection([{ ticket_type_id: "secret", qty: 1 }], types, avail).problems[0].code).toBe("access_code");
    expect(priceSelection([{ ticket_type_id: "secret", qty: 1 }], types, avail, new Set(["secret"])).problems).toEqual([]);
    expect(priceSelection([{ ticket_type_id: "nope", qty: 1 }], types, avail).problems[0].code).toBe("unknown_type");
    expect(priceSelection([{ ticket_type_id: "pwyw", qty: 1 }, { ticket_type_id: "pwyw", qty: 1 }], types, avail).problems[0].code).toBe("duplicate_line");
  });
  it("caps total seats per order", () => {
    const big = Array.from({ length: 6 }, (_, i) => tt({ id: `t${i}`, max_per_order: 10, remaining: null }));
    const a = resolveAvailability(big, { now: NOW });
    const r = priceSelection(big.map((t) => ({ ticket_type_id: t.id, qty: 10 })), big, a);
    expect(r.problems.some((p) => p.code === "too_many")).toBe(true);
  });
});

describe("codes, attendees, answers", () => {
  it("ticket codes use the unambiguous alphabet and normalise typed input", () => {
    const code = makeTicketCode(Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 255]));
    expect(code).toHaveLength(10);
    expect([...code].every((c) => CODE_ALPHABET.includes(c))).toBe(true);
    expect(formatTicketCode("ABCDE12345")).toBe("ABCDE-12345");
    expect(normaliseTicketCode(" abcde-1234o ")).toBe("ABCDE12340");
    expect(normaliseTicketCode("il")).toBe("11");
  });
  it("seat holders default to the buyer", () => {
    const s = seatHolders(3, [{ name: "Ann", email: "ann@example.test" }], { name: "Bob", email: "bob@example.test" });
    expect(s.map((p) => p.name)).toEqual(["Ann", "Bob", "Bob"]);
  });
  it("required questions", () => {
    const qs = [
      { id: "diet", label: "Diet", type: "select" as const, required: true, options: ["veg", "any"] },
      { id: "coc", label: "Code of conduct", type: "checkbox" as const, required: true },
      { id: "co", label: "Company", type: "text" as const, required: false },
    ];
    expect(missingAnswers(qs, {})).toEqual(["Diet", "Code of conduct"]);
    expect(missingAnswers(qs, { diet: "meat", coc: true })).toEqual(["Diet"]);
    expect(missingAnswers(qs, { diet: "veg", coc: true })).toEqual([]);
  });
});

describe("schemas", () => {
  it("event input is strict and validates URLs", () => {
    const base = { title: "Launch", starts_at: "2026-07-01T18:00:00Z", ends_at: "2026-07-01T21:00:00Z" };
    expect(EventInputSchema.safeParse(base).success).toBe(true);
    expect(EventInputSchema.safeParse({ ...base, bogus: 1 }).success).toBe(false);
    expect(EventInputSchema.safeParse({ ...base, online_url: "javascript:alert(1)" }).success).toBe(false);
    expect(HoldRequestSchema.safeParse({ lines: [{ ticket_type_id: "a", qty: 0 }] }).success).toBe(false);
  });
  it("slugify + attendee tag", () => {
    expect(slugify("Café Night: Jazz & Wine!")).toBe("cafe-night-jazz-wine");
    expect(slugify("!!!")).toBe("event");
    expect(attendeeTag("x".repeat(80))).toHaveLength(60);
  });
});

describe("ics, csv, sparkline", () => {
  it("builds a folded RFC 5545 calendar with escaping", () => {
    const ics = buildEventIcs({ uid: "e1@test", title: "Talk; with, commas", starts_at: "2026-07-01T18:00:00Z", ends_at: "2026-07-01T19:30:00Z", location: "Hall A", description: "x".repeat(200) }, NOW);
    expect(ics).toContain("DTSTART:20260701T180000Z");
    expect(ics).toContain("DTEND:20260701T193000Z");
    expect(ics).toContain("SUMMARY:Talk\\; with\\, commas");
    expect(ics.split("\r\n").every((l) => l.length <= 75)).toBe(true);
    expect(buildEventIcs({ uid: "u", title: "t", starts_at: NOW.toISOString(), ends_at: NOW.toISOString(), status: "cancelled" })).toContain("STATUS:CANCELLED");
  });
  it("csv guards formulas and quotes", () => {
    expect(csvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
    const t: TicketDTO = { id: "t", event_id: "e", ticket_type_id: "x", ticket_type_name: "GA", order_id: "o", seat_no: 1, code: "ABCDE12345", holder_name: "@evil", holder_email: "a@b.test", answers: { diet: "veg", coc: true }, contact_id: null, status: "valid", price_minor: 1000, currency: "USD", refunded_minor: 0, checked_in_at: null, checked_in_gate: null, transfer_count: 0, created_at: NOW.toISOString() };
    const csv = attendeesCsv([t], [{ id: "diet", label: "Diet", type: "text", required: false }, { id: "coc", label: "CoC", type: "checkbox", required: false }]);
    expect(csv.split("\n")[1]).toBe("ABCDE-12345,'@evil,a@b.test,GA,valid,1000,USD,,,veg,yes");
  });
  it("daily series zero-fills and sparkline scales", () => {
    const s = dailySeries([{ day: "2026-06-01", n: 4 }], 3, NOW);
    expect(s).toEqual([{ day: "2026-05-30", n: 0 }, { day: "2026-05-31", n: 0 }, { day: "2026-06-01", n: 4 }]);
    expect(sparklinePoints([0, 4], 100, 20)).toBe("0,19 100,1");
    expect(sparklinePoints([])).toBe("");
  });
});

describe("time zone inputs", () => {
  it("round-trips wall-clock times in a zone, across DST", async () => {
    const { utcToZonedInput, zonedInputToUtc } = await import("../pure");
    expect(zonedInputToUtc("2026-07-01T18:00", "Europe/London")).toBe("2026-07-01T17:00:00.000Z");
    expect(zonedInputToUtc("2026-01-15T09:30", "America/New_York")).toBe("2026-01-15T14:30:00.000Z");
    expect(zonedInputToUtc("2026-03-10T10:00", "Asia/Kolkata")).toBe("2026-03-10T04:30:00.000Z");
    expect(utcToZonedInput("2026-07-01T17:00:00Z", "Europe/London")).toBe("2026-07-01T18:00");
    expect(zonedInputToUtc("bad", "UTC")).toBeNull();
  });
});
