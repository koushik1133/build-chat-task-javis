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

  it("an invoice edit that sends lines says which lines it started from; a quote edit does not", () => {
    const src = read("src/app/(app)/billing/page.tsx");
    expect(src).toContain("if (invoiceDoc) patch.expected_lines_version = invoiceDoc.lines_version;");
  });

  it("copying a document is offered only to people who can edit, and opens as a new one", () => {
    const src = read("src/app/(app)/billing/page.tsx");
    expect(src).toContain('canEdit && { label: "Copy to new quote"');
    expect(src).toContain('canEdit && { label: "Copy to new invoice"');
    expect(src).toContain("existing={editing}");
    expect(src).toContain("copyFrom={copying}");
    expect(src).toContain("(copied from ${copy.from})");
  });

  it("statements and stopping follow-ups are offered only to people who can edit", () => {
    const src = read("src/app/(app)/billing/page.tsx");
    expect(src).toContain('{canEdit && invoiceView === "invoices" && invoices.length > 0 && (');
    expect(src).toContain("canEdit && waiting && (followupsOn || q.followups_stopped)");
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
