import { describe, expect, it } from "vitest";
import { withTax } from "../pack-price";

describe("withTax", () => {
  it("adds tax rounded half up on the line", () => {
    expect(withTax(10_000, 0)).toEqual({ tax: 0, total: 10_000 });
    expect(withTax(10_000, 2000)).toEqual({ tax: 2000, total: 12_000 });
    expect(withTax(9_995, 825)).toEqual({ tax: 825, total: 10_820 });
    expect(withTax(1_001, 500)).toEqual({ tax: 50, total: 1_051 });
  });
});
