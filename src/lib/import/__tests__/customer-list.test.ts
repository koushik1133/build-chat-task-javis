import { describe, expect, it } from "vitest";
import { detectCustomerList } from "../customer-list";

describe("detectCustomerList", () => {
  it("a Square customer export is a customer list", () => {
    const g = detectCustomerList(["Reference ID", "First Name", "Last Name", "Email Address", "Phone Number", "Company Name", "Creation Source", "First Visit", "Last Visit", "Transaction Count", "Total Spend", "Memo"]);
    expect(g.looksLikeCustomerList).toBe(true);
    expect(g.suggestedLifecycle).toBe("customer");
    expect(g.because).toContain("Total Spend");
  });

  it("a plain contacts sheet stays a lead list", () => {
    const g = detectCustomerList(["Name", "Email", "Phone", "Company", "Notes"]);
    expect(g).toEqual({ looksLikeCustomerList: false, suggestedLifecycle: "lead", because: [] });
  });

  it("two soft hints are enough, one is not", () => {
    expect(detectCustomerList(["Name", "Email", "Customer"]).looksLikeCustomerList).toBe(false);
    expect(detectCustomerList(["Name", "Email", "Customer type", "Member"]).looksLikeCustomerList).toBe(true);
  });

  it("a file that carries its own stage per row is left alone", () => {
    expect(detectCustomerList(["Name", "Email", "Stage", "Total Spend"]).looksLikeCustomerList).toBe(false);
  });
});
