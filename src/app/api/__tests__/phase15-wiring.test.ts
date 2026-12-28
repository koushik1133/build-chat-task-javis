import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Screens cannot be rendered in a unit test here, so these read the source for the wiring that links a screen to the
 * feature behind it. A change that removes the link fails here instead of going unnoticed.
 */
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("screens are wired to the features built for them", () => {
  it("Billing shows 'Create job' on accepted quotes only", () => {
    const src = read("src/app/(app)/billing/page.tsx");
    expect(src).toContain('import { CreateJobFromQuoteButton } from "@/components/jobs/create-job-from-quote-button"');
    expect(src).toContain('{q.status === "accepted" && <CreateJobFromQuoteButton quoteId={q.id} quoteNumber={q.number} />}');
  });

  it("Payment plans picks a customer by searching, not from a list of the first 200 contacts", () => {
    const src = read("src/components/payment-plans/plans-tab.tsx");
    expect(src).toContain("<CustomerPicker value={customer} onChange={setCustomer} />");
    expect(src).not.toContain("/api/crm/contacts?limit=200");
    expect(src).toContain("contact_id: customer.id");
  });

  it("Inventory starts on low stock for ?low=1 and Orders on the status in ?status=", () => {
    expect(read("src/app/(app)/inventory/page.tsx")).toMatch(/get\("low"\) === "1"\) setLowOnly\(true\)/);
    const orders = read("src/app/(app)/orders/page.tsx");
    expect(orders).toContain('search.get("status")');
    expect(orders).toContain("useState<Filter>(initialFilter)");
  });

  it("the customer form carries the receipts switch and the pipeline total uses the workspace currency", () => {
    const src = read("src/app/(app)/crm/page.tsx");
    expect(src).toContain("receipt_emails_opt_out");
    expect(src).toContain("Do not email payment receipts");
    expect(src).not.toMatch(/\$\{totalDealValue|\$\{Number\(contact\.deal_value\)/);
    expect(src).toContain("fmt.currency");
  });
});
