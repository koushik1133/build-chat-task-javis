import { describe, expect, it } from "vitest";
import { ROUTE_LIST } from "@/lib/public-api/registry";
import { AREA_LABELS, API_AREAS, hasScope, readScope } from "@/lib/public-api/scopes";
import { AREAS } from "@/lib/auth/roles";
import { TOOL_MODULE_AREA, scopeForTool } from "@/lib/agents/tool-scopes";

/** Profit, the ledger and the bank are a permission of their own: a key or an agent that may only bill must not read them. */
describe("the books scope", () => {
  it("has a label and a v1 area of its own, and every area has a label", () => {
    expect(AREA_LABELS.books).toBe("Books and bank");
    expect(API_AREAS).toContain("books");
    for (const a of AREAS) expect(AREA_LABELS[a], a).toBeTruthy();
  });

  it("guards every ledger and bank API route with read:books", () => {
    const books = ROUTE_LIST.filter((r) => r.path.startsWith("/ledger") || r.path.startsWith("/bank-feeds"));
    expect(books.map((r) => r.id).sort()).toEqual(["getBalanceSheet", "getJournalEntry", "getProfitAndLoss", "getTrialBalance", "listBankFeeds", "listJournalEntries", "listLedgerAccounts"]);
    for (const r of books) expect(r.scope, r.id).toBe("read:books");
  });

  it("a key that may only read billing cannot read the books; read:books and write:books can", () => {
    expect(hasScope(["read:billing", "write:billing"], readScope("books"))).toBe(false);
    expect(hasScope(["read:books"], "read:books")).toBe(true);
    expect(hasScope(["write:books"], "read:books")).toBe(true);
    expect(hasScope(["mcp"], "read:books")).toBe(true);
  });

  it("the books agent tools need the books scope, not billing", () => {
    expect(TOOL_MODULE_AREA.books).toBe("books");
    expect(scopeForTool({ module: "books", scope: "read" })).toBe("read:books");
    expect(scopeForTool({ module: "books", scope: "write" })).toBe("write:books");
    // Day-to-day billing tools keep the billing scope.
    expect(scopeForTool({ module: "billing", scope: "read" })).toBe("read:billing");
  });
});
