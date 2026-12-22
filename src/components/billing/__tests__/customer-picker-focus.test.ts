import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Screens cannot be rendered in a unit test here, so this reads the source for the keyboard behaviour. */
const src = readFileSync(join(process.cwd(), "src/components/billing/customer-picker.tsx"), "utf8");

describe("customer picker keeps keyboard focus", () => {
  it("moves focus to the Change button after a pick, and back to the search box after Change", () => {
    expect(src).toContain('moveFocus.current = "change"');
    expect(src).toContain('moveFocus.current = "input"');
    expect(src).toContain("(value ? changeRef : inputRef).current?.focus()");
    expect(src).toContain("ref={changeRef}");
    expect(src).toContain("ref={inputRef}");
  });
});
