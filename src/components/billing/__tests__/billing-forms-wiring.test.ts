import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Screens cannot be rendered in a unit test here, so these read the source for behaviour that was once wrong. */
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("billing forms", () => {
  it("an edit sends the lines only when they, the customer or the currency changed (sending them re-taxes the document)", () => {
    const src = read("src/app/(app)/billing/page.tsx");
    expect(src).toContain('"contact_id" in patch || "currency" in patch || JSON.stringify(clean) !== JSON.stringify(doc?.items ?? [])');
    expect(src).toContain("if (!linesLocked && linesChanged) {");
  });

  it("Enter in the customer search never picks a match for text that has since changed", () => {
    expect(read("src/components/billing/customer-picker.tsx")).toContain("if (resultsFor === q.trim() && results[active]) pick(results[active]);");
  });

  it("Enter in a line description keeps the typed text unless a suggestion was highlighted", () => {
    const src = read("src/components/billing/catalog-description.tsx");
    expect(src).toContain("useState(-1)");
    expect(src).toContain('e.key === "Enter" && results[active]');
  });

  it("a payments list that failed to load says so and can be tried again", () => {
    const src = read("src/components/billing/record-payment.tsx");
    expect(src).toContain("setLoadFailed(true)");
    expect(src).toContain("Try again");
  });
});
