import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { typedValue } from "@/lib/lookup/kinds";

/** Contact fields on older records hold whatever was typed; those must stay readable. */
describe("a saved value with no record behind it", () => {
  it("shows what was typed by hand", () => {
    for (const v of ["Dave", "Acme Ltd", "dave@example.com", "+44 7700 900000"]) expect(typedValue(v)).toBe(v);
  });

  it("never shows an id", () => {
    expect(typedValue(randomUUID())).toBeNull();
    expect(typedValue(randomUUID().toUpperCase())).toBeNull();
  });
});
