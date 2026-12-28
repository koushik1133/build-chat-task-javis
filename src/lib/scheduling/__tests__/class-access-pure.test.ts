import { describe, expect, it } from "vitest";
import { OPEN_ACCESS, clampDiscountBp, needsProvenEmail, parsePlanIds, planCounts, seatTerms, type AccessRule } from "../class-access-pure";

const rule = (over: Partial<AccessRule>): AccessRule => ({ ...OPEN_ACCESS, ...over });

describe("seatTerms (membership first)", () => {
  it("an open class changes nothing", () => {
    expect(seatTerms(OPEN_ACCESS, true)).toEqual({ allowed: true, included: false, discountBp: 0 });
    expect(seatTerms(OPEN_ACCESS, false)).toEqual({ allowed: true, included: false, discountBp: 0 });
  });
  it("members only: members are in and included, others are refused", () => {
    expect(seatTerms(rule({ mode: "members_only" }), true)).toEqual({ allowed: true, included: true, discountBp: 0 });
    expect(seatTerms(rule({ mode: "members_only" }), false).allowed).toBe(false);
  });
  it("free for members: members are included, everyone else may still book the usual way", () => {
    expect(seatTerms(rule({ mode: "members_free" }), true).included).toBe(true);
    expect(seatTerms(rule({ mode: "members_free" }), false)).toEqual({ allowed: true, included: false, discountBp: 0 });
  });
  it("discount: only members get it and it never makes the seat free", () => {
    const r = rule({ mode: "members_discount", discountBp: 2000 });
    expect(seatTerms(r, true)).toEqual({ allowed: true, included: false, discountBp: 2000 });
    expect(seatTerms(r, false)).toEqual({ allowed: true, included: false, discountBp: 0 });
  });
});

describe("planCounts", () => {
  it("no plans listed means any plan", () => {
    expect(planCounts({ planIds: [] }, "gold")).toBe(true);
  });
  it("a list limits it", () => {
    expect(planCounts({ planIds: ["gold"] }, "gold")).toBe(true);
    expect(planCounts({ planIds: ["gold"] }, "basic")).toBe(false);
  });
});

describe("parsing", () => {
  it("reads a JSON list of plan ids and ignores junk", () => {
    expect(parsePlanIds('["a","b"]')).toEqual(["a", "b"]);
    expect(parsePlanIds('["a", 3, null, ""]')).toEqual(["a"]);
    expect(parsePlanIds("not json")).toEqual([]);
    expect(parsePlanIds(null)).toEqual([]);
    expect(parsePlanIds('{"a":1}')).toEqual([]);
  });
  it("clamps the discount to 0..10000 basis points", () => {
    expect(clampDiscountBp(2500)).toBe(2500);
    expect(clampDiscountBp(-5)).toBe(0);
    expect(clampDiscountBp(99_999)).toBe(10_000);
    expect(clampDiscountBp("abc")).toBe(0);
  });
});

describe("needsProvenEmail", () => {
  it("members-only and pay-first classes go through the emailed link so nothing about an address leaks", () => {
    expect(needsProvenEmail("members_only", false)).toBe(true);
    expect(needsProvenEmail("open", true)).toBe(true);
    expect(needsProvenEmail("members_free", true)).toBe(true);
    expect(needsProvenEmail("open", false)).toBe(false);
    expect(needsProvenEmail("members_discount", false)).toBe(false);
  });
});
